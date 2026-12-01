import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { ModalOverlay, Modal, Dialog } from "@/components/application/modals/modal";
import { useInsightMetadataOptions } from "@/hooks/use-insight-metadata-options";
import { useMainCategories } from "@/hooks/use-main-categories";
import vodEditorI18n from "@/i18n/vod-editor-i18n";
import { deleteEditorPoster, uploadEditorPosters } from "@/services/editor-posters.service";
import { httpClient } from "@/services/http-client";
import type { InsightMetadataOption } from "@/services/insight-metadata-options.service";
import {
  normalizeEditorClipMainCategoryIds,
  normalizeEditorClipTagsList,
  type EditorClipInsightInfo,
  type EditorClipMetadataPatch,
  type EditorClipPoster,
  type EditorSubClip,
} from "@/types/editor";
import { cx } from "@/utils/cx";
import { cleanEditorClipInsightInfo } from "@/utils/editor-clip-insight-info";
import { buildThumbnailUrl } from "./editor-constants";
import { formatTime } from "./editor-timeline";

const TITLE_MAX = 100;
const DESCRIPTION_MAX = 240;
const LONG_DESCRIPTION_MAX = 500;
const LABEL_TITLE_MAX = 30;

const inputClass =
  "h-[38px] w-full rounded-md border border-[#e1e4e9] bg-white px-2.5 text-sm font-normal text-[#2f3237] outline-none focus:border-[#1f5ce0] disabled:cursor-not-allowed disabled:bg-[#f6f7f9]";
const hintClass = "text-[11.5px] font-normal leading-snug text-[#6b7079]";

function clonePosters(list: EditorClipPoster[] | undefined): EditorClipPoster[] {
  return list ? list.map((p) => ({ ...p })) : [];
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Epoch ms → `YYYY-MM-DD` in local time (for `<input type="date">`). */
function msToDateInput(ms: number | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Epoch ms → `YYYY-MM-DDTHH:mm` in local time (for `<input type="datetime-local">`). */
function msToDateTimeInput(ms: number | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${msToDateInput(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dateInputToMs(value: string): number | undefined {
  if (!value) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  const ms = new Date(y, (m || 1) - 1, d || 1).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

function dateTimeInputToMs(value: string): number | undefined {
  if (!value) return undefined;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

function Field({ label, required, children, className }: { label: string; required?: boolean; children: ReactNode; className?: string }) {
  return (
    <label className={cx("flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-[#2f3237]", className)}>
      <span>
        {label}
        {required ? (
          <span aria-hidden className="text-[#b42328]">
            {" "}
            *
          </span>
        ) : null}
      </span>
      {children}
    </label>
  );
}

function OptionSelect({
  value,
  onChange,
  options,
  emptyLabel,
  ariaLabel,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  options: InsightMetadataOption[];
  emptyLabel: string;
  ariaLabel?: string;
}) {
  const known = !value || options.some((o) => o.id === value);
  return (
    <select
      aria-label={ariaLabel}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || undefined)}
      className={inputClass}
    >
      <option value="">{emptyLabel}</option>
      {!known && value ? <option value={value}>{value}</option> : null}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.title}
        </option>
      ))}
    </select>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex items-center gap-2.5 text-[13.5px] text-[#2f3237] disabled:cursor-not-allowed"
    >
      <span
        className={cx(
          "relative h-[21px] w-[38px] shrink-0 rounded-full transition-colors",
          checked ? "bg-[#1f5ce0]" : "bg-[#d5d9e0]",
        )}
      >
        <span
          className={cx(
            "absolute top-[2px] size-[17px] rounded-full bg-white transition-[left]",
            checked ? "left-[19px]" : "left-[2px]",
          )}
        />
      </span>
      {label}
    </button>
  );
}

interface EditorClipMetadataModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  clip: EditorSubClip | null;
  /** VOD clip URL for capture-poster thumbnails (same as timeline). */
  clipUrl: string;
  channelId: string;
  onSave: (clipId: string, patch: EditorClipMetadataPatch) => void;
  onSeek?: (timeSeconds: number) => void;
  /** When true, all fields are read-only (e.g. clip is encoding). Only Close is available. */
  readOnly?: boolean;
}

function EditorClipMetadataModalBody({
  isOpen,
  onOpenChange,
  clip,
  clipUrl,
  channelId,
  onSave,
  onSeek,
  readOnly = false,
}: EditorClipMetadataModalProps) {
  const { t } = useTranslation("vodEditor", { keyPrefix: "clipDetails" });
  const fileRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [exportTitle, setExportTitle] = useState(true);
  const [exportDescription, setExportDescription] = useState(true);
  const [draftPosters, setDraftPosters] = useState<EditorClipPoster[]>([]);
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState("");
  const [draftMainCategoryId, setDraftMainCategoryId] = useState<string | undefined>(undefined);
  const [info, setInfo] = useState<EditorClipInsightInfo>({});
  const [castInput, setCastInput] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const { mainCategories, loading: mainCategoriesLoading, error: mainCategoriesError } = useMainCategories(isOpen);
  const { options, errors: optionErrors, loading: optionsLoading, error: optionsError } = useInsightMetadataOptions(isOpen);

  useEffect(() => {
    if (!isOpen || !clip) return;
    setTitle(clip.title ?? "");
    setDescription(clip.description ?? "");
    setExportTitle(clip.syndicationExportTitle !== false);
    setExportDescription(clip.syndicationExportDescription !== false);
    setDraftPosters(clonePosters(clip.posters));
    setDraftTags(normalizeEditorClipTagsList(clip.tags ?? []));
    setKeywordInput("");
    setDraftMainCategoryId(normalizeEditorClipMainCategoryIds(clip.mainCategory)[0]);
    setInfo({ ...(clip.insightInfo ?? {}) });
    setCastInput((clip.insightInfo?.cast ?? []).join(", "));
    setMoreOpen(Object.keys(cleanEditorClipInsightInfo(clip.insightInfo)).length > 0);
    setUploadError(null);
  }, [isOpen, clip]);

  const mainCategoryOptions = useMemo<InsightMetadataOption[]>(
    () => mainCategories.map((category) => ({ id: category.id, title: category.title })),
    [mainCategories],
  );

  const setInfoField = useCallback(<K extends keyof EditorClipInsightInfo>(key: K, value: EditorClipInsightInfo[K]) => {
    setInfo((prev) => ({ ...prev, [key]: value }));
  }, []);

  /** Single-select over an Insight relation stored as an id array. */
  const relationSelect = (key: "listClassification" | "genre" | "secondCategory" | "rating" | "featureCategory" | "trailer", emptyLabel = t("select")) => (
    <OptionSelect
      value={info[key]?.[0]}
      onChange={(id) => setInfoField(key, id ? [id] : undefined)}
      options={options[key] ?? []}
      emptyLabel={optionsLoading ? t("loading") : emptyLabel}
    />
  );

  const addKeywords = useCallback((raw: string) => {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return;
    setDraftTags((prev) => normalizeEditorClipTagsList([...prev, ...parts]));
    setKeywordInput("");
  }, []);

  const onKeywordKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addKeywords(keywordInput);
    } else if (e.key === "Backspace" && !keywordInput && draftTags.length > 0) {
      setDraftTags((prev) => prev.slice(0, -1));
    }
  };

  const handleClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  const canSave = !readOnly && title.trim().length > 0 && description.trim().length > 0;

  const handleApply = useCallback(() => {
    if (!clip || !canSave) return;
    const mainCategoryIds = normalizeEditorClipMainCategoryIds(draftMainCategoryId ? [draftMainCategoryId] : []);
    const cast = castInput.split(",").map((s) => s.trim()).filter(Boolean);
    const cleaned = cleanEditorClipInsightInfo({ ...info, cast });
    onSave(clip.id, {
      title: title.trim().slice(0, TITLE_MAX),
      description: description.trim().slice(0, DESCRIPTION_MAX),
      posters: draftPosters,
      tags: normalizeEditorClipTagsList([...draftTags, ...keywordInput.split(",")]),
      mainCategory: mainCategoryIds.length ? mainCategoryIds : undefined,
      insightInfo: Object.keys(cleaned).length ? cleaned : undefined,
      syndicationExportTitle: exportTitle ? undefined : false,
      syndicationExportDescription: exportDescription ? undefined : false,
    });
    onOpenChange(false);
  }, [
    clip,
    canSave,
    draftMainCategoryId,
    castInput,
    info,
    onSave,
    title,
    description,
    draftPosters,
    draftTags,
    keywordInput,
    exportTitle,
    exportDescription,
    onOpenChange,
  ]);

  const removePoster = useCallback(
    async (p: EditorClipPoster) => {
      if (readOnly) return;
      if (p.kind === "upload" && channelId) {
        try {
          await deleteEditorPoster(channelId, p.id);
        } catch (e) {
          console.warn("deleteEditorPoster:", e);
        }
      }
      setDraftPosters((prev) => prev.filter((x) => x.id !== p.id));
    },
    [channelId, readOnly],
  );

  const onFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      if (readOnly) return;
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (files.length === 0) return;
      if (!channelId.trim()) {
        setUploadError(t("poster.channelRequired"));
        return;
      }
      setUploadError(null);
      setUploading(true);
      try {
        const rows = await uploadEditorPosters(channelId, files);
        setDraftPosters((prev) => [
          ...prev,
          ...rows.map((r) => ({
            kind: "upload" as const,
            id: r.id,
            originalName: r.originalName,
            storedRelative: r.storedRelative,
            previewUrl: r.previewUrl,
            mime: r.mime,
          })),
        ]);
      } catch (err) {
        setUploadError(httpClient.getErrorMessage(err));
      } finally {
        setUploading(false);
      }
    },
    [channelId, readOnly, t],
  );

  if (!clip) return null;

  const failedOptions = Object.keys(optionErrors).map((key) => t(`fields.${key}`));
  const loadError = [mainCategoriesError, optionsError].filter(Boolean).join(" · ");

  return (
    <ModalOverlay isOpen={isOpen} onOpenChange={onOpenChange} isDismissable isKeyboardDismissDisabled={false}>
      <Modal>
        <Dialog
          aria-label={t("title")}
          className="mx-4 flex w-full justify-center outline-hidden sm:mx-auto"
          style={{ maxWidth: moreOpen ? 1080 : 640 }}
        >
          <div className="relative flex max-h-[90vh] w-full flex-col gap-3 overflow-y-auto rounded-[10px] bg-white px-5 py-[18px] text-[#2f3237] shadow-[0_20px_50px_rgba(0,0,0,.25)]">
            <button
              type="button"
              onClick={handleClose}
              aria-label={t("close")}
              className="absolute top-2.5 right-3 border-0 bg-transparent text-lg text-[#8a93a3] hover:text-[#2f3237]"
            >
              ×
            </button>

            <div className="pr-8">
              <b className="text-[17px] font-semibold">{t("title")}</b>
              <div className={hintClass}>
                {t("subtitle", { order: clip.order, start: formatTime(clip.startTime), end: formatTime(clip.endTime) })}
              </div>
            </div>

            {readOnly ? (
              <p className="m-0 rounded-md border border-[#e6e9ee] bg-[#f6f7f9] px-3 py-2 text-xs text-[#555b63]">{t("readOnly")}</p>
            ) : null}

            <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
              <label className="flex flex-col gap-1.5 text-[13px] font-medium text-[#2f3237]">
                <span>
                  {t("fields.title")}
                  <span aria-hidden className="text-[#b42328]">
                    {" "}
                    *
                  </span>
                </span>
                <span className={cx(hintClass, "self-end")}>
                  {title.length} / {TITLE_MAX}
                </span>
                <input
                  required
                  aria-required="true"
                  value={title}
                  maxLength={TITLE_MAX}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("fields.titlePlaceholder")}
                  className={inputClass}
                />
              </label>
              <label className="-mt-1 flex cursor-pointer items-center gap-2 text-[13px] text-[#3a3f47]">
                <input
                  type="checkbox"
                  checked={exportTitle}
                  onChange={(e) => setExportTitle(e.target.checked)}
                  className="m-0 size-[17px] accent-[#1f5ce0]"
                />
                {t("fields.exportTitle")}
              </label>

              <Field label={t("fields.description")} required>
                <textarea
                  required
                  aria-required="true"
                  rows={3}
                  value={description}
                  maxLength={DESCRIPTION_MAX}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("fields.descriptionPlaceholder")}
                  className={cx(inputClass, "h-auto resize-y py-2")}
                />
                <span className={cx(hintClass, "self-end")}>
                  {t("characters", { count: description.length, max: DESCRIPTION_MAX })}
                </span>
              </Field>
              <label className="-mt-1 flex cursor-pointer items-center gap-2 text-[13px] text-[#3a3f47]">
                <input
                  type="checkbox"
                  checked={exportDescription}
                  onChange={(e) => setExportDescription(e.target.checked)}
                  className="m-0 size-[17px] accent-[#1f5ce0]"
                />
                {t("fields.exportDescription")}
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t("fields.listClassification")}>{relationSelect("listClassification")}</Field>
                <Field label={t("fields.mainCategory")}>
                  <OptionSelect
                    value={draftMainCategoryId}
                    onChange={setDraftMainCategoryId}
                    options={mainCategoryOptions}
                    emptyLabel={mainCategoriesLoading ? t("loading") : t("select")}
                  />
                </Field>
              </div>

              <div className="flex flex-col gap-1.5 text-[13px] font-medium text-[#2f3237]">
                <span>{t("fields.keywords")}</span>
                <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-[#e1e4e9] px-2 py-1">
                  {draftTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded bg-[#dde6f7] py-[3px] pr-1 pl-2 text-[13px] font-normal text-[#1f5ce0]"
                    >
                      {tag}
                      {readOnly ? null : (
                        <button
                          type="button"
                          aria-label={t("fields.removeKeyword", { keyword: tag })}
                          onClick={() => setDraftTags((prev) => prev.filter((x) => x !== tag))}
                          className="px-0.5 leading-none text-[#1f5ce0] hover:text-[#0a3fb8]"
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                  <input
                    value={keywordInput}
                    onChange={(e) => setKeywordInput(e.target.value)}
                    onKeyDown={onKeywordKeyDown}
                    onBlur={() => addKeywords(keywordInput)}
                    placeholder={t("fields.keywordsPlaceholder")}
                    aria-label={t("fields.keywordsPlaceholder")}
                    className="h-7 min-w-[120px] flex-1 border-0 bg-transparent text-[13px] font-normal outline-0"
                  />
                </div>
              </div>
            </fieldset>

            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              className="self-start border-0 bg-transparent py-1 text-[13.5px] font-semibold text-[#1f5ce0]"
            >
              {moreOpen ? t("hideMore") : t("showMore")}
            </button>

            {moreOpen ? (
              <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-3.5 border-0 border-t border-[#eef0f3] p-0 pt-3.5">
                <span className={hintClass}>{t("moreHint")}</span>
                {failedOptions.length > 0 ? (
                  <span className="text-xs text-[#b42328]">{t("optionsError", { list: failedOptions.join(", ") })}</span>
                ) : null}
                <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3 md:grid-cols-3">
                  <Field label={t("fields.longDescription")} className="md:row-span-2">
                    <textarea
                      rows={5}
                      value={info.longDescription ?? ""}
                      maxLength={LONG_DESCRIPTION_MAX}
                      onChange={(e) => setInfoField("longDescription", e.target.value)}
                      placeholder={t("fields.longDescriptionPlaceholder")}
                      className={cx(inputClass, "h-auto resize-y py-2")}
                    />
                    <span className={cx(hintClass, "self-end")}>
                      {t("characters", { count: (info.longDescription ?? "").length, max: LONG_DESCRIPTION_MAX })}
                    </span>
                  </Field>
                  <Field label={t("fields.genre")}>{relationSelect("genre")}</Field>
                  <Field label={t("fields.secondCategory")}>{relationSelect("secondCategory")}</Field>
                  <Field label={t("fields.rating")}>{relationSelect("rating")}</Field>
                  <Field label={t("fields.featureCategory")}>{relationSelect("featureCategory")}</Field>
                  <Field label={t("fields.cast")}>
                    <input
                      value={castInput}
                      onChange={(e) => setCastInput(e.target.value)}
                      placeholder={t("fields.castPlaceholder")}
                      className={inputClass}
                    />
                  </Field>
                  <Field label={t("fields.airDate")}>
                    <input
                      type="date"
                      value={msToDateInput(info.airDate)}
                      onChange={(e) => setInfoField("airDate", dateInputToMs(e.target.value))}
                      className={inputClass}
                    />
                  </Field>
                  <Field label={t("fields.trailer")}>{relationSelect("trailer", t("none"))}</Field>
                  <Field label={t("fields.iabCategory")}>
                    <OptionSelect
                      value={info.iabCategory}
                      onChange={(value) => setInfoField("iabCategory", value)}
                      options={options.iabCategory ?? []}
                      emptyLabel={optionsLoading ? t("loading") : t("select")}
                    />
                  </Field>
                  <Field label={t("fields.publishDate")}>
                    <input
                      type="datetime-local"
                      value={msToDateTimeInput(info.publishDate)}
                      onChange={(e) => setInfoField("publishDate", dateTimeInputToMs(e.target.value))}
                      className={inputClass}
                    />
                  </Field>
                  <Field label={t("fields.unpublishDate")}>
                    <input
                      type="datetime-local"
                      value={msToDateTimeInput(info.unpublishDate)}
                      onChange={(e) => setInfoField("unpublishDate", dateTimeInputToMs(e.target.value))}
                      className={inputClass}
                    />
                  </Field>
                  <Field label={t("fields.labelTitle")}>
                    <input
                      value={info.labelTitle ?? ""}
                      maxLength={LABEL_TITLE_MAX}
                      onChange={(e) => setInfoField("labelTitle", e.target.value)}
                      className={inputClass}
                    />
                    <span className={cx(hintClass, "self-end")}>
                      {t("characters", { count: (info.labelTitle ?? "").length, max: LABEL_TITLE_MAX })}
                    </span>
                  </Field>
                  <Field label={t("fields.customText")}>
                    <input
                      value={info.customText ?? ""}
                      onChange={(e) => setInfoField("customText", e.target.value)}
                      className={inputClass}
                    />
                  </Field>
                </div>

                <div className="flex flex-wrap gap-10">
                  <Toggle
                    checked={info.deleteAfterUnpublish === true}
                    onChange={(next) => setInfoField("deleteAfterUnpublish", next || undefined)}
                    label={t("fields.deleteAfterUnpublish")}
                  />
                  <Toggle
                    checked={info.nextEpisodeEnabled === true}
                    onChange={(next) => setInfoField("nextEpisodeEnabled", next || undefined)}
                    label={t("fields.nextEpisodeEnabled")}
                  />
                </div>

                <div className="flex flex-col gap-1.5 text-[13px] font-medium text-[#2f3237]">
                  <span>{t("fields.posters")}</span>
                  <span className={hintClass}>{t("fields.postersHint")}</span>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                    multiple
                    className="hidden"
                    onChange={onFileChange}
                  />
                  <div className="flex flex-wrap gap-2">
                    {draftPosters.map((p, index) => {
                      const src =
                        p.kind === "upload"
                          ? p.previewUrl
                          : clipUrl.trim() && channelId.trim()
                            ? buildThumbnailUrl(clipUrl, p.timeSeconds, channelId)
                            : "";
                      return (
                        <span
                          key={p.id}
                          className={cx(
                            "group relative aspect-video w-[120px] overflow-hidden rounded-md bg-[#2b3a55]",
                            index === 0 && "border-[3px] border-[#1f5ce0]",
                          )}
                        >
                          {src ? <img src={src} alt="" loading="lazy" className="size-full object-cover" /> : null}
                          {index === 0 ? (
                            <span className="absolute top-[3px] left-[3px] rounded-[3px] bg-black/55 px-1 py-px text-[9px] font-semibold text-white">
                              {t("poster.default")}
                            </span>
                          ) : null}
                          {p.kind === "capture" ? (
                            <button
                              type="button"
                              onClick={() => onSeek?.(p.timeSeconds)}
                              title={t("poster.capture", { time: formatTime(p.timeSeconds) })}
                              className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-[10px] font-semibold text-white"
                            >
                              {formatTime(p.timeSeconds)}
                            </button>
                          ) : null}
                          {readOnly ? null : (
                            <button
                              type="button"
                              aria-label={t("poster.remove")}
                              onClick={() => void removePoster(p)}
                              className="absolute top-[3px] right-[3px] hidden size-5 items-center justify-center rounded-full bg-black/60 text-xs text-white group-focus-within:flex group-hover:flex"
                            >
                              ×
                            </button>
                          )}
                        </span>
                      );
                    })}
                    <button
                      type="button"
                      disabled={readOnly || uploading || !channelId.trim()}
                      onClick={() => fileRef.current?.click()}
                      className="aspect-video w-[120px] rounded-md border border-dashed border-[#a9b4c6] bg-white text-xs font-semibold text-[#1f5ce0] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {uploading ? t("poster.uploading") : t("poster.upload")}
                    </button>
                  </div>
                  {uploadError ? <span className="text-xs text-[#b42328]">{uploadError}</span> : null}
                </div>
              </fieldset>
            ) : null}

            {loadError ? <span className="text-xs text-[#b42328]">{loadError}</span> : null}

            <div className="flex items-center justify-end gap-2.5 border-t border-[#eef0f3] pt-3">
              {!readOnly && !canSave ? <span className={cx(hintClass, "mr-auto")}>{t("requiredHint")}</span> : null}
              <button type="button" onClick={handleClose} className="h-9 border-0 bg-transparent px-3.5 text-sm">
                {readOnly ? t("close") : t("cancel")}
              </button>
              {readOnly ? null : (
                <button
                  type="button"
                  onClick={handleApply}
                  disabled={!canSave}
                  className="h-9 rounded-md border-0 bg-[#555b63] px-[18px] text-sm font-semibold text-white hover:bg-[#3a3f47] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("save")}
                </button>
              )}
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Clip details (title, description, Insight VOD Info fields, posters) for Live2VOD timeline and realtime. */
export function EditorClipMetadataModal(props: EditorClipMetadataModalProps) {
  return (
    <I18nextProvider i18n={vodEditorI18n}>
      <EditorClipMetadataModalBody {...props} />
    </I18nextProvider>
  );
}
