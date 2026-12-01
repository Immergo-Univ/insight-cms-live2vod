import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { I18nextProvider, useTranslation } from "react-i18next";
import { ModalOverlay, Modal, Dialog } from "@/components/application/modals/modal";
import {
  SYNDICATION_PLATFORM_META,
  SYNDICATION_PLATFORM_ORDER,
  type SyndicationPlatform,
} from "@/components/syndication/syndication-settings-model";
import vodEditorI18n from "@/i18n/vod-editor-i18n";
import {
  fetchSyndicationAccountSettings,
  fetchTenantSyndicationStatus,
  fetchTenantSyndicationTiktokCreatorInfo,
  type SyndicationAccountSettings,
  type TenantSyndicationStatus,
  type TiktokCreatorInfo,
} from "@/services/tenant-syndication.service";
import { normalizeEditorClipTagsList, type EditorClipSyndication, type EditorSubClip } from "@/types/editor";
import { cx } from "@/utils/cx";
import { buildThumbnailUrl } from "./editor-constants";
import { formatTime } from "./editor-timeline";

type FieldValue = string | boolean | string[];

type Option = { value: string; label: string };

type FieldDef =
  | { kind: "text" | "textarea"; key: string; label: string; required?: boolean; max?: number; help?: string; default: string }
  | { kind: "segment" | "select"; key: string; label: string; help?: string; options: Option[]; default: string }
  | { kind: "toggle"; key: string; label: string; help?: string; default: boolean; locked?: boolean }
  /** `base` chips are always sent (clip + account tags); the value holds only the extra ones. */
  | { kind: "chips"; key: string; label: string; help?: string; base: string[]; default: string[] };

type Account = {
  id: string;
  platform: SyndicationPlatform;
  displayName: string;
  status: "active" | "pending_selection";
};

type Destination = {
  key: string;
  platform: SyndicationPlatform;
  accountId: string;
  /** Only values the user set (or that were saved on the clip); everything else uses the field default. */
  values: Record<string, FieldValue>;
};

type ClipMeta = { title: string; description: string; tags: string[] };

type UploadEntry = {
  state?: string;
  message?: string;
  error?: string;
  watchUrl?: string;
  tweetUrl?: string;
  permalinkUrl?: string;
  shareUrl?: string;
};

type LooseBranch = {
  enabled?: boolean;
  options?: Record<string, unknown>;
  accountIds?: string[];
  accountOptions?: Record<string, Record<string, unknown>>;
  upload?: unknown;
  uploads?: Record<string, UploadEntry>;
};

const YOUTUBE_CATEGORY_IDS = ["25", "24", "27", "17", "22"];
const TIKTOK_PRIVACY_LEVELS = ["PUBLIC_TO_EVERYONE", "FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"];
const AVATAR_COLORS = ["#0b2a6b", "#7a6a4a", "#2f6f4f", "#6b3fa0", "#a0522d", "#1f5ce0", "#8a2d4f"];

const inputBase =
  "w-full rounded-md border bg-white px-2.5 text-sm text-[#2f3237] outline-none focus:border-[#1f5ce0] disabled:cursor-not-allowed disabled:bg-[#f6f7f9]";

const destKey = (platform: SyndicationPlatform, accountId: string) => `${platform}:${accountId}`;

function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 3);
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function settingString(settings: SyndicationAccountSettings | undefined, key: string, fallback: string): string {
  const v = settings?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : fallback;
}

/** Mirrors the backend `applyTextTemplate` so the defaults match what will be posted. */
function applyTemplate(template: string, meta: ClipMeta): string {
  return template
    .split("{title}")
    .join(meta.title)
    .split("{short_description}")
    .join(meta.description)
    .split("{long_description}")
    .join(meta.description)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clipMetaOf(clip: EditorSubClip): ClipMeta {
  return {
    title: clip.syndicationExportTitle === false ? "" : (clip.title ?? "").trim(),
    description: clip.syndicationExportDescription === false ? "" : (clip.description ?? "").trim(),
    tags: normalizeEditorClipTagsList(clip.tags ?? []),
  };
}

function fieldsFor(
  platform: SyndicationPlatform,
  settings: SyndicationAccountSettings | undefined,
  meta: ClipMeta,
  creatorInfo: TiktokCreatorInfo | null,
  t: TFunction,
): FieldDef[] {
  const template = (key: string, fallback: string) => applyTemplate(settingString(settings, key, fallback), meta);
  switch (platform) {
    case "youtube": {
      const accountTags = Array.isArray(settings?.tags) ? settings.tags.map((x) => String(x)) : [];
      const categoryId = settingString(settings, "categoryId", "25");
      const categories = YOUTUBE_CATEGORY_IDS.includes(categoryId) ? YOUTUBE_CATEGORY_IDS : [...YOUTUBE_CATEGORY_IDS, categoryId];
      return [
        { kind: "text", key: "titleOverride", label: t("fields.title"), required: true, max: 100, default: template("titleTemplate", "{title}") || meta.title },
        {
          kind: "textarea",
          key: "descriptionOverride",
          label: t("fields.description"),
          required: true,
          max: 5000,
          default: template("descriptionTemplate", "{short_description}") || meta.description,
        },
        {
          kind: "chips",
          key: "tagsExtra",
          label: t("fields.tags"),
          help: t("fields.tagsHelp"),
          base: normalizeEditorClipTagsList([...accountTags, ...meta.tags]),
          default: [],
        },
        {
          kind: "segment",
          key: "privacyStatus",
          label: t("fields.visibility"),
          options: ["public", "unlisted", "private"].map((v) => ({ value: v, label: t(`options.${v}`) })),
          default: settingString(settings, "privacyStatus", "private"),
        },
        {
          kind: "select",
          key: "categoryId",
          label: t("fields.category"),
          options: categories.map((id) => ({ value: id, label: t(`options.cat${id}`, { defaultValue: id }) })),
          default: categoryId,
        },
        {
          kind: "segment",
          key: "selfDeclaredMadeForKids",
          label: t("fields.audience"),
          options: [
            { value: "false", label: t("options.notForKids") },
            { value: "true", label: t("options.forKids") },
          ],
          default: settings?.selfDeclaredMadeForKids === true ? "true" : "false",
        },
      ];
    }
    case "facebook":
      return [
        { kind: "text", key: "titleOverride", label: t("fields.title"), required: true, max: 255, default: template("titleTemplate", "{title}") || meta.title },
        {
          kind: "textarea",
          key: "descriptionOverride",
          label: t("fields.description"),
          required: true,
          max: 63206,
          default: template("descriptionTemplate", "{short_description}") || meta.description,
        },
      ];
    case "instagram":
      return [
        { kind: "textarea", key: "captionOverride", label: t("fields.caption"), required: true, max: 2200, default: template("captionTemplate", "{title}\n\n{short_description}") },
        {
          kind: "segment",
          key: "mediaType",
          label: t("fields.igAs"),
          options: [
            { value: "reels", label: t("options.reel") },
            { value: "feed", label: t("options.feed") },
          ],
          default: settings?.mediaType === "feed" ? "feed" : "reels",
        },
      ];
    case "twitter":
      return [
        { kind: "textarea", key: "textOverride", label: t("fields.postText"), required: true, max: 280, default: template("textTemplate", "{title}") || meta.title },
        {
          kind: "segment",
          key: "replySettings",
          label: t("fields.whoCanReply"),
          options: ["everyone", "following", "mentionedUsers"].map((v) => ({ value: v, label: t(`options.${v}`) })),
          default: settingString(settings, "replySettings", "everyone"),
        },
      ];
    case "tiktok": {
      const allowed = (creatorInfo?.privacy_level_options ?? []).filter((v) => TIKTOK_PRIVACY_LEVELS.includes(v));
      const levels = allowed.length ? TIKTOK_PRIVACY_LEVELS.filter((v) => allowed.includes(v)) : TIKTOK_PRIVACY_LEVELS;
      const accountLevel = settingString(settings, "privacyLevel", "SELF_ONLY");
      const commentsAllowed = settings?.allowComments !== false && creatorInfo?.comment_disabled !== true;
      return [
        { kind: "textarea", key: "captionOverride", label: t("fields.caption"), required: true, max: 2200, default: template("captionTemplate", "{title}\n\n{short_description}") },
        {
          kind: "segment",
          key: "privacyLevel",
          label: t("fields.whoCanWatch"),
          options: levels.map((v) => ({ value: v, label: t(`options.${v}`) })),
          default: levels.includes(accountLevel) ? accountLevel : levels[levels.length - 1],
        },
        {
          kind: "toggle",
          key: "allowComments",
          label: t("fields.allowComments"),
          help: commentsAllowed ? undefined : t("fields.allowCommentsLocked"),
          default: commentsAllowed,
          locked: !commentsAllowed,
        },
      ];
    }
  }
}

function valueOf(dest: Destination, field: FieldDef): FieldValue {
  return dest.values[field.key] ?? field.default;
}

function isEdited(field: FieldDef, value: FieldValue): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string" && typeof field.default === "string") return value.trim() !== field.default.trim();
  return value !== field.default;
}

function isMissing(field: FieldDef, value: FieldValue): boolean {
  return (field.kind === "text" || field.kind === "textarea") && !!field.required && !String(value).trim();
}

function isTooLong(field: FieldDef, value: FieldValue): boolean {
  return (field.kind === "text" || field.kind === "textarea") && !!field.max && String(value).length > field.max;
}

/** Saved clip options → field values (inverse of `destinationOptions`). */
function valuesFromOptions(platform: SyndicationPlatform, raw: Record<string, unknown>): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  const text = (key: string) => {
    const v = raw[key];
    if (typeof v === "string" && v.trim()) out[key] = v;
  };
  const choice = (key: string) => {
    const v = raw[key];
    if (typeof v === "string" && v.trim()) out[key] = v.trim();
  };
  if (platform === "youtube") {
    text("titleOverride");
    text("descriptionOverride");
    choice("privacyStatus");
    choice("categoryId");
    if (typeof raw.selfDeclaredMadeForKids === "boolean") out.selfDeclaredMadeForKids = String(raw.selfDeclaredMadeForKids);
    if (Array.isArray(raw.tagsExtra) && raw.tagsExtra.length) out.tagsExtra = normalizeEditorClipTagsList(raw.tagsExtra.map(String));
  } else if (platform === "facebook") {
    text("titleOverride");
    text("descriptionOverride");
  } else if (platform === "instagram") {
    text("captionOverride");
    choice("mediaType");
  } else if (platform === "twitter") {
    text("textOverride");
    choice("replySettings");
  } else {
    text("captionOverride");
    choice("privacyLevel");
    if (raw.disableComment === true) out.allowComments = false;
  }
  return out;
}

/** Field values → per-account publish options; untouched fields are left to the account defaults. */
function destinationOptions(dest: Destination, fields: FieldDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const value = valueOf(dest, field);
    if (!isEdited(field, value)) continue;
    if (field.kind === "text" || field.kind === "textarea") out[field.key] = String(value).trim();
    else if (field.kind === "chips") out[field.key] = value;
    else if (field.kind === "toggle") {
      if (field.key === "allowComments" && value === false) out.disableComment = true;
    } else if (field.key === "selfDeclaredMadeForKids") out[field.key] = value === "true";
    else out[field.key] = value;
  }
  return out;
}

function uploadLink(u: UploadEntry): string | undefined {
  return u.watchUrl || u.tweetUrl || u.permalinkUrl || u.shareUrl;
}

const UPLOAD_PILL: Record<string, { bg: string; fg: string }> = {
  published: { bg: "#e9f7ef", fg: "#1a8a5a" },
  failed: { bg: "#fdecec", fg: "#b42328" },
  uploading: { bg: "#eaf1fe", fg: "#1f5ce0" },
  pending: { bg: "#eaf1fe", fg: "#1f5ce0" },
};

function AccountAvatar({ account, size }: { account: Account; size: number }) {
  const meta = SYNDICATION_PLATFORM_META[account.platform];
  const badge = size >= 36 ? 17 : 16;
  return (
    <span className="relative flex-none" style={{ width: size, height: size }}>
      <span
        className="flex items-center justify-center rounded-full font-bold text-white italic"
        style={{ width: size, height: size, background: avatarColor(account.id), fontSize: size >= 36 ? 11 : 10 }}
      >
        {initials(account.displayName)}
      </span>
      <span
        aria-hidden
        className="absolute flex items-center justify-center rounded-full border-2 border-white font-bold text-white"
        style={{
          right: -4,
          bottom: -3,
          minWidth: badge,
          height: badge,
          padding: "0 3px",
          boxSizing: "border-box",
          background: meta.iconBg,
          fontSize: size >= 36 ? 8 : 7.5,
        }}
      >
        {meta.glyph}
      </span>
    </span>
  );
}

function Segmented({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex flex-wrap gap-[3px] self-start rounded-lg bg-[#f1f3f6] p-[3px]">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={cx(
              "rounded-md border-0 px-[11px] py-1.5 text-[12.5px] font-semibold disabled:cursor-not-allowed",
              on ? "bg-white text-[#1f5ce0] shadow-[0_1px_3px_rgba(16,24,40,.15)]" : "bg-transparent text-[#555b63]",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function SwitchField({
  checked,
  onChange,
  label,
  onText,
  offText,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  onText: string;
  offText: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="mt-1.5 inline-flex items-center gap-2 self-start border-0 bg-transparent p-0 text-[12.5px] text-[#555b63] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span
        className={cx("flex h-[21px] w-[38px] items-center rounded-full px-[3px]", checked ? "justify-end bg-[#1f5ce0]" : "justify-start bg-[#c4cad3]")}
      >
        <span className="size-[15px] rounded-full bg-white" />
      </span>
      {checked ? onText : offText}
    </button>
  );
}

function ChipsField({
  base,
  extra,
  onChange,
  label,
  placeholder,
  disabled,
}: {
  base: string[];
  extra: string[];
  onChange: (next: string[]) => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
}) {
  const [input, setInput] = useState("");
  const add = () => {
    const tag = input.trim().replace(/,$/, "").trim();
    setInput("");
    if (!tag || base.includes(tag) || extra.includes(tag)) return;
    onChange([...extra, tag]);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !input && extra.length) {
      onChange(extra.slice(0, -1));
    }
  };
  return (
    <div className="flex min-h-[38px] flex-wrap items-center gap-[5px] rounded-md border border-[#e1e4e9] px-2 py-1">
      {base.map((tag) => (
        <span key={`b-${tag}`} className="inline-flex h-[26px] items-center rounded-full bg-[#e3e9f5] px-[9px] text-[12.5px] text-[#1f3f86]">
          {tag}
        </span>
      ))}
      {extra.map((tag) => (
        <span key={`e-${tag}`} className="inline-flex h-[26px] items-center gap-1 rounded-full bg-[#fff4e5] px-[9px] text-[12.5px] text-[#b45309]">
          {tag}
          {disabled ? null : (
            <button
              type="button"
              aria-label={`Remove ${tag}`}
              onClick={() => onChange(extra.filter((x) => x !== tag))}
              className="border-0 bg-transparent p-0 text-[13px] leading-none text-[#b45309]"
            >
              ×
            </button>
          )}
        </span>
      ))}
      <input
        value={input}
        disabled={disabled}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={add}
        placeholder={placeholder}
        aria-label={label}
        className="h-[26px] min-w-[70px] flex-1 border-0 bg-transparent text-[13px] outline-none"
      />
    </div>
  );
}

function FieldRow({
  field,
  value,
  onChange,
  disabled,
}: {
  field: FieldDef;
  value: FieldValue;
  onChange: (value: FieldValue) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("vodEditor", { keyPrefix: "syndicate" });
  const missing = isMissing(field, value);
  const edited = isEdited(field, value);
  const borderColor = missing ? "#d64545" : edited ? "#e8a54a" : "#e1e4e9";
  const required = (field.kind === "text" || field.kind === "textarea") && field.required;
  const max = field.kind === "text" || field.kind === "textarea" ? field.max : undefined;
  const length = String(value).length;

  let control: ReactNode = null;
  if (field.kind === "text") {
    control = (
      <input
        value={String(value)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-label={field.label}
        className={cx(inputBase, "h-[38px]")}
        style={{ borderColor }}
      />
    );
  } else if (field.kind === "textarea") {
    control = (
      <textarea
        rows={3}
        value={String(value)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-label={field.label}
        className={cx(inputBase, "resize-y py-2 leading-normal")}
        style={{ borderColor }}
      />
    );
  } else if (field.kind === "segment") {
    control = <Segmented value={String(value)} options={field.options} onChange={onChange} ariaLabel={field.label} disabled={disabled} />;
  } else if (field.kind === "select") {
    control = (
      <select
        value={String(value)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-label={field.label}
        className={cx(inputBase, "h-[38px] max-w-[320px]")}
        style={{ borderColor }}
      >
        {field.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (field.kind === "toggle") {
    control = (
      <SwitchField
        checked={value === true}
        onChange={onChange}
        label={field.label}
        onText={t("on")}
        offText={t("off")}
        disabled={disabled || field.locked}
      />
    );
  } else if (field.kind === "chips") {
    control = (
      <ChipsField
        base={field.base}
        extra={Array.isArray(value) ? value : []}
        onChange={onChange}
        label={field.label}
        placeholder={t("addPlaceholder")}
        disabled={disabled}
      />
    );
  }

  return (
    <div className="grid grid-cols-[170px_minmax(0,1fr)] items-start gap-x-4 gap-y-1.5 border-b border-[#f3f4f6] py-[9px]">
      <span className="flex flex-col gap-0.5 pt-[9px] text-[13px] font-medium">
        <span>
          {field.label}
          {required ? (
            <span aria-hidden className="text-[#b42328]">
              {" "}
              *
            </span>
          ) : null}
        </span>
        {field.help ? <span className="text-[11.5px] font-normal text-[#6b7079]">{field.help}</span> : null}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {control}
        {missing ? (
          <span role="alert" className="text-xs font-medium text-[#b42328]">
            {t("required", { field: field.label.split(" (")[0] })}
          </span>
        ) : null}
        {max ? (
          <span className={cx("self-end text-[11.5px]", length > max ? "text-[#b42328]" : "text-[#6b7079]")}>
            {length.toLocaleString("en-US")} / {max.toLocaleString("en-US")}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function destinationSummary(platform: SyndicationPlatform, fields: FieldDef[], dest: Destination, t: TFunction): string {
  const label = (key: string) => {
    const field = fields.find((f) => f.key === key);
    if (!field || (field.kind !== "segment" && field.kind !== "select")) return "";
    const v = String(valueOf(dest, field));
    return field.options.find((o) => o.value === v)?.label ?? v;
  };
  switch (platform) {
    case "youtube":
      return t("summary.youtube", { visibility: label("privacyStatus"), category: label("categoryId") });
    case "facebook":
      return t("summary.facebook");
    case "instagram":
      return t("summary.instagram", { mediaType: label("mediaType") });
    case "twitter":
      return t("summary.twitter", { reply: label("replySettings") });
    case "tiktok":
      return t("summary.tiktok", { who: label("privacyLevel") });
  }
}

function DestinationCard({
  account,
  dest,
  fields,
  open,
  upload,
  readOnly,
  onToggle,
  onRemove,
  onChange,
  onReset,
}: {
  account: Account;
  dest: Destination;
  fields: FieldDef[];
  open: boolean;
  upload: UploadEntry | null;
  readOnly: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onChange: (key: string, value: FieldValue) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation("vodEditor", { keyPrefix: "syndicate" });
  const missing = fields.some((f) => isMissing(f, valueOf(dest, f)));
  const tooLong = fields.some((f) => isTooLong(f, valueOf(dest, f)));
  const edited = fields.some((f) => isEdited(f, valueOf(dest, f)));
  const invalid = missing || tooLong;
  const hasTitle = fields.some((f) => f.key === "titleOverride");
  const statusText = missing
    ? t(hasTitle ? "status.missing" : "status.missingText")
    : tooLong
      ? t("status.tooLong")
      : edited
        ? t("status.edited")
        : t("status.clipDetails");
  const statusStyle = invalid
    ? { background: "#fdecec", color: "#b42328" }
    : edited
      ? { background: "#fff4e5", color: "#b45309" }
      : { background: "#f1f3f6", color: "#555b63" };
  const uploadStyle = upload?.state ? UPLOAD_PILL[upload.state] : undefined;
  const link = upload ? uploadLink(upload) : undefined;

  return (
    <div
      className="overflow-hidden rounded-[10px] border bg-white"
      style={{ borderColor: invalid ? "#d64545" : open ? "#1f5ce0" : "#e6e9ee" }}
    >
      <div className="flex items-center gap-3 px-3.5 py-2.5" style={{ background: open ? "#f4f7fe" : "#ffffff" }}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-3 border-0 bg-transparent p-0 text-left text-inherit"
        >
          <AccountAvatar account={account} size={36} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <b className="truncate text-sm font-semibold">{account.displayName}</b>
            <span className="truncate text-xs text-[#6b7079]">
              {SYNDICATION_PLATFORM_META[account.platform].label} · {destinationSummary(account.platform, fields, dest, t)}
            </span>
          </span>
          {uploadStyle ? (
            <span
              className="inline-flex h-[22px] flex-none items-center rounded-full px-[9px] text-[11.5px] font-semibold"
              style={{ background: uploadStyle.bg, color: uploadStyle.fg }}
            >
              {t(`upload.${upload?.state}`)}
            </span>
          ) : null}
          <span className="inline-flex h-[22px] flex-none items-center rounded-full px-[9px] text-[11.5px] font-semibold" style={statusStyle}>
            {statusText}
          </span>
          <span aria-hidden className="flex-none text-[13px] text-[#8a93a3]">
            {open ? "▲" : "▼"}
          </span>
        </button>
        {readOnly ? null : (
          <button
            type="button"
            onClick={onRemove}
            aria-label={t("remove", { name: account.displayName })}
            className="flex-none border-0 bg-transparent px-0.5 text-lg text-[#8a93a3] hover:text-[#2f3237]"
          >
            ×
          </button>
        )}
      </div>
      {open ? (
        <div className="border-t border-[#eef0f3] px-4 pt-1.5 pb-3.5">
          {upload?.state ? (
            <p className="mt-2 mb-1 text-xs text-[#555b63]">
              {upload.message || t(`upload.${upload.state}`)}
              {upload.error ? <span className="block text-[#b42328]">{upload.error}</span> : null}
              {link ? (
                <a href={link} target="_blank" rel="noreferrer" className="ml-1 font-semibold text-[#1f5ce0]">
                  {t("upload.view")}
                </a>
              ) : null}
            </p>
          ) : null}
          {fields.map((field) => (
            <FieldRow
              key={field.key}
              field={field}
              value={valueOf(dest, field)}
              onChange={(v) => onChange(field.key, v)}
              disabled={readOnly}
            />
          ))}
          <div className="flex items-center gap-2.5 pt-2.5 text-[12.5px] text-[#6b7079]">
            <span className="flex-1">{t("defaultsNote", { name: account.displayName })}</span>
            {edited && !readOnly ? (
              <button type="button" onClick={onReset} className="border-0 bg-transparent p-0 text-[12.5px] font-semibold text-[#1f5ce0]">
                {t("reset")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DestinationPicker({
  accounts,
  platforms,
  selected,
  onCancel,
  onApply,
}: {
  accounts: Account[];
  platforms: SyndicationPlatform[];
  selected: string[];
  onCancel: () => void;
  onApply: (keys: string[]) => void;
}) {
  const { t } = useTranslation("vodEditor", { keyPrefix: "syndicate.picker" });
  const [draft, setDraft] = useState<string[]>(selected);
  const [query, setQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState<SyndicationPlatform | "all">("all");

  const rows = accounts.filter((a) => {
    if (platformFilter !== "all" && a.platform !== platformFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return a.displayName.toLowerCase().includes(q) || SYNDICATION_PLATFORM_META[a.platform].label.toLowerCase().includes(q);
  });
  const manageHref = `/social-media${typeof window !== "undefined" ? window.location.search : ""}`;
  const chips: Array<{ id: SyndicationPlatform | "all"; label: string }> = [
    { id: "all", label: t("all") },
    ...platforms.map((p) => ({ id: p, label: SYNDICATION_PLATFORM_META[p].shortLabel })),
  ];

  return (
    <div className="absolute inset-0 z-10 flex items-start justify-center bg-[rgba(20,24,33,.35)] px-5 py-[70px]">
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="flex max-h-full w-full max-w-[640px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_24px_60px_rgba(0,0,0,.3)]">
        <div className="bg-[#0a3fb8] px-5 py-3.5 font-bold tracking-[.03em] text-white">{t("title")}</div>
        <div className="flex flex-col gap-2.5 px-5 pt-3.5 pb-2">
          <span className="text-[13px] text-[#555b63]">{t("hint")}</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            className={cx(inputBase, "h-[38px] border-[#e1e4e9]")}
          />
          <div className="flex flex-wrap gap-1.5">
            {chips.map((c) => {
              const on = platformFilter === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setPlatformFilter(c.id)}
                  className={cx(
                    "h-7 rounded-full border px-[11px] text-[12.5px] font-semibold",
                    on ? "border-[#1f5ce0] bg-[#1f5ce0] text-white" : "border-[#d5d9e0] bg-white text-[#2f3237]",
                  )}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="max-h-[470px] min-h-0 overflow-y-auto border-t border-[#eef0f3]">
          {rows.length === 0 ? <p className="m-0 px-5 py-6 text-center text-[13px] text-[#6b7079]">{t("empty")}</p> : null}
          {rows.map((a) => {
            const key = destKey(a.platform, a.id);
            const on = draft.includes(key);
            const off = a.status !== "active";
            return (
              <label
                key={key}
                className={cx("flex items-center gap-3 border-b border-[#f1f2f4] px-5 py-2.5", off ? "cursor-not-allowed opacity-55" : "cursor-pointer")}
                style={{ background: on ? "#f4f7fe" : "#ffffff" }}
              >
                <input
                  type="checkbox"
                  checked={on}
                  disabled={off}
                  onChange={() => setDraft((d) => (on ? d.filter((x) => x !== key) : [...d, key]))}
                  className="size-[17px] accent-[#1f5ce0]"
                />
                <AccountAvatar account={a} size={34} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <b className="truncate text-sm font-semibold">{a.displayName}</b>
                  <span className="text-xs text-[#6b7079]">{SYNDICATION_PLATFORM_META[a.platform].label}</span>
                </span>
                <span className="text-xs" style={{ color: off ? "#b42328" : "#1a8a5a" }}>
                  {off ? t("finishSetup") : t("connected")}
                </span>
              </label>
            );
          })}
        </div>
        <div className="flex items-center gap-2.5 border-t border-[#eef0f3] px-5 py-3">
          <a href={manageHref} target="_blank" rel="noreferrer" className="flex-1 text-[13px] font-semibold text-[#1f5ce0]">
            {t("manage")}
          </a>
          <button type="button" onClick={onCancel} className="h-[38px] rounded-lg border border-[#d5d9e0] bg-white px-3.5 font-medium">
            {t("cancel")}
          </button>
          <button
            type="button"
            onClick={() => onApply(draft)}
            className="h-[38px] rounded-lg border-0 bg-[#1f5ce0] px-4 font-semibold text-white"
          >
            {draft.length ? t("use", { count: draft.length }) : t("useNone")}
          </button>
        </div>
      </div>
    </div>
  );
}

interface EditorSyndicationModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  clip: EditorSubClip | null;
  /**
   * Read-only syndication upload results from the latest encode job's editorSpec. Drives the
   * per-destination result feedback without mutating the editable clip configuration.
   */
  syndicationResults?: EditorClipSyndication | null;
  clipUrl: string;
  channelId: string;
  readOnly?: boolean;
  /** Opens the clip details modal (stacked over this one). */
  onEditClipDetails?: () => void;
  syndicationYoutubeEnabled?: boolean;
  syndicationYoutubeDefaultEnabled?: boolean;
  syndicationTwitterEnabled?: boolean;
  syndicationTwitterDefaultEnabled?: boolean;
  syndicationFacebookEnabled?: boolean;
  syndicationFacebookDefaultEnabled?: boolean;
  syndicationInstagramEnabled?: boolean;
  syndicationInstagramDefaultEnabled?: boolean;
  syndicationTiktokEnabled?: boolean;
  syndicationTiktokDefaultEnabled?: boolean;
  onSave?: (clipId: string, syndication: EditorClipSyndication | undefined) => void;
}

function EditorSyndicationModalBody({
  isOpen,
  onOpenChange,
  tenantId,
  clip,
  syndicationResults,
  clipUrl,
  channelId,
  readOnly = false,
  onEditClipDetails,
  syndicationYoutubeEnabled = false,
  syndicationYoutubeDefaultEnabled = false,
  syndicationTwitterEnabled = false,
  syndicationTwitterDefaultEnabled = false,
  syndicationFacebookEnabled = false,
  syndicationFacebookDefaultEnabled = false,
  syndicationInstagramEnabled = false,
  syndicationInstagramDefaultEnabled = false,
  syndicationTiktokEnabled = false,
  syndicationTiktokDefaultEnabled = false,
  onSave,
}: EditorSyndicationModalProps) {
  const { t } = useTranslation("vodEditor", { keyPrefix: "syndicate" });
  const [status, setStatus] = useState<TenantSyndicationStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [creatorInfo, setCreatorInfo] = useState<TiktokCreatorInfo | null>(null);
  const [accountSettings, setAccountSettings] = useState<Record<string, SyndicationAccountSettings>>({});
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [openKey, setOpenKey] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const hydratedFor = useRef<string | null>(null);
  const requestedSettings = useRef(new Set<string>());

  const enabledFlags = useMemo<Record<SyndicationPlatform, boolean>>(
    () => ({
      youtube: syndicationYoutubeEnabled,
      facebook: syndicationFacebookEnabled,
      instagram: syndicationInstagramEnabled,
      twitter: syndicationTwitterEnabled,
      tiktok: syndicationTiktokEnabled,
    }),
    [syndicationYoutubeEnabled, syndicationFacebookEnabled, syndicationInstagramEnabled, syndicationTwitterEnabled, syndicationTiktokEnabled],
  );
  const defaultFlags = useMemo<Record<SyndicationPlatform, boolean>>(
    () => ({
      youtube: syndicationYoutubeDefaultEnabled,
      facebook: syndicationFacebookDefaultEnabled,
      instagram: syndicationInstagramDefaultEnabled,
      twitter: syndicationTwitterDefaultEnabled,
      tiktok: syndicationTiktokDefaultEnabled,
    }),
    [
      syndicationYoutubeDefaultEnabled,
      syndicationFacebookDefaultEnabled,
      syndicationInstagramDefaultEnabled,
      syndicationTwitterDefaultEnabled,
      syndicationTiktokDefaultEnabled,
    ],
  );
  const platforms = useMemo(() => SYNDICATION_PLATFORM_ORDER.filter((p) => enabledFlags[p]), [enabledFlags]);

  const loadStatus = useCallback(
    async (silent = false) => {
      const id = tenantId.trim();
      if (!id) return;
      if (!silent) setStatusLoading(true);
      setStatusError(null);
      try {
        setStatus(await fetchTenantSyndicationStatus(id));
      } catch (e) {
        if (!silent) setStatusError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!silent) setStatusLoading(false);
      }
    },
    [tenantId],
  );

  useEffect(() => {
    if (isOpen) {
      void loadStatus();
      return;
    }
    hydratedFor.current = null;
    requestedSettings.current.clear();
    setStatus(null);
    setAccountSettings({});
    setDestinations([]);
    setOpenKey("");
    setPickerOpen(false);
  }, [isOpen, loadStatus]);

  // Accounts connected in another tab (Manage integrations) show up when the user comes back.
  useEffect(() => {
    if (!isOpen) return;
    const onFocus = () => void loadStatus(true);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isOpen, loadStatus]);

  const tiktokConnected = !!status?.tiktok.connected && enabledFlags.tiktok;
  useEffect(() => {
    if (!isOpen || !tiktokConnected || creatorInfo) return;
    let cancelled = false;
    fetchTenantSyndicationTiktokCreatorInfo(tenantId.trim())
      .then((info) => {
        if (!cancelled) setCreatorInfo(info);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, tiktokConnected, creatorInfo, tenantId]);

  const accounts = useMemo<Account[]>(
    () =>
      status
        ? platforms.flatMap((p) =>
            status[p].accounts.map((a) => ({ id: a.id, platform: p, displayName: a.displayName, status: a.status })),
          )
        : [],
    [status, platforms],
  );
  const accountByKey = useMemo(() => new Map(accounts.map((a) => [destKey(a.platform, a.id), a])), [accounts]);

  useEffect(() => {
    if (!isOpen || !clip || !status || hydratedFor.current === clip.id) return;
    hydratedFor.current = clip.id;
    const synd = clip.syndication as Record<string, LooseBranch | undefined> | undefined;
    const next: Destination[] = [];
    for (const platform of platforms) {
      const active = status[platform].accounts.filter((a) => a.status === "active").map((a) => a.id);
      const branch = synd?.[platform];
      let ids: string[] = [];
      if (branch) {
        if (branch.enabled === true) ids = Array.isArray(branch.accountIds) ? branch.accountIds.map(String) : active;
      } else if (defaultFlags[platform]) {
        ids = active;
      }
      for (const accountId of ids) {
        if (!active.includes(accountId)) continue;
        const raw = { ...asRecord(branch?.options), ...asRecord(branch?.accountOptions?.[accountId]) };
        next.push({ key: destKey(platform, accountId), platform, accountId, values: valuesFromOptions(platform, raw) });
      }
    }
    setDestinations(next);
  }, [isOpen, clip, status, platforms, defaultFlags]);

  useEffect(() => {
    const id = tenantId.trim();
    if (!id) return;
    for (const d of destinations) {
      if (requestedSettings.current.has(d.key)) continue;
      requestedSettings.current.add(d.key);
      fetchSyndicationAccountSettings(id, d.platform, d.accountId)
        .then((settings) => setAccountSettings((prev) => ({ ...prev, [d.key]: settings })))
        .catch(() => requestedSettings.current.delete(d.key));
    }
  }, [destinations, tenantId]);

  const meta = useMemo(() => (clip ? clipMetaOf(clip) : { title: "", description: "", tags: [] }), [clip]);

  const rows = useMemo(
    () =>
      destinations
        .map((dest) => {
          const account = accountByKey.get(dest.key);
          if (!account) return null;
          const fields = fieldsFor(dest.platform, accountSettings[dest.key], meta, creatorInfo, t);
          const invalid = fields.some((f) => isMissing(f, valueOf(dest, f)) || isTooLong(f, valueOf(dest, f)));
          const branch = syndicationResults?.[dest.platform] as LooseBranch | undefined;
          const upload = branch?.uploads?.[dest.accountId] ?? null;
          return { dest, account, fields, invalid, upload };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null),
    [destinations, accountByKey, accountSettings, meta, creatorInfo, syndicationResults, t],
  );

  const invalidCount = rows.filter((r) => r.invalid).length;
  const count = rows.length;

  const updateValue = useCallback((key: string, field: string, value: FieldValue) => {
    setDestinations((prev) => prev.map((d) => (d.key === key ? { ...d, values: { ...d.values, [field]: value } } : d)));
  }, []);

  const applyPicker = useCallback(
    (keys: string[]) => {
      setDestinations((prev) => {
        const kept = prev.filter((d) => keys.includes(d.key));
        const added = keys
          .filter((k) => !prev.some((d) => d.key === k))
          .map((k) => accountByKey.get(k))
          .filter((a): a is Account => !!a)
          .map((a) => ({ key: destKey(a.platform, a.id), platform: a.platform, accountId: a.id, values: {} }));
        return [...kept, ...added];
      });
      setPickerOpen(false);
    },
    [accountByKey],
  );

  const handleClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  const handleSave = useCallback(() => {
    if (!clip || readOnly || !onSave || invalidCount > 0) return;
    const prevSynd = clip.syndication as Record<string, LooseBranch | undefined> | undefined;
    const next: Record<string, unknown> = {};
    for (const platform of platforms) {
      const platformRows = rows.filter((r) => r.dest.platform === platform);
      if (!platformRows.length) {
        // Keep "default enabled" networks off once the user removed all their destinations.
        if (defaultFlags[platform]) next[platform] = { enabled: false, options: {} };
        continue;
      }
      const accountOptions: Record<string, Record<string, unknown>> = {};
      for (const r of platformRows) {
        const options = destinationOptions(r.dest, r.fields);
        if (Object.keys(options).length) accountOptions[r.dest.accountId] = options;
      }
      const prev = prevSynd?.[platform];
      next[platform] = {
        enabled: true,
        options: {},
        accountIds: platformRows.map((r) => r.dest.accountId),
        ...(Object.keys(accountOptions).length ? { accountOptions } : {}),
        ...(prev?.upload ? { upload: prev.upload } : {}),
        ...(prev?.uploads ? { uploads: prev.uploads } : {}),
      };
    }
    onSave(clip.id, Object.keys(next).length ? (next as EditorClipSyndication) : undefined);
    onOpenChange(false);
  }, [clip, readOnly, onSave, invalidCount, platforms, rows, defaultFlags, onOpenChange]);

  if (!clip) return null;

  const posters = clip.posters ?? [];
  const firstPoster = posters[0];
  const previewUrl = firstPoster
    ? firstPoster.kind === "upload"
      ? firstPoster.previewUrl
      : clipUrl.trim() && channelId.trim()
        ? buildThumbnailUrl(clipUrl, firstPoster.timeSeconds, channelId)
        : undefined
    : undefined;
  const footNote = invalidCount
    ? t("footer.missing", { count: invalidCount })
    : count
      ? t("footer.count", { count })
      : t("footer.none");
  const exportedTitle = clip.syndicationExportTitle === false ? t("notExported") : clip.title?.trim() || t("none");
  const exportedDescription =
    clip.syndicationExportDescription === false ? t("notExported") : clip.description?.trim() || t("none");

  return (
    <ModalOverlay isOpen={isOpen} onOpenChange={onOpenChange} isDismissable isKeyboardDismissDisabled={false}>
      <Modal>
        <Dialog aria-label={t("title", { order: clip.order })} className="mx-4 flex w-full justify-center outline-hidden sm:mx-auto" style={{ maxWidth: 1180 }}>
          <div className="relative flex h-[min(860px,90vh)] w-full flex-col overflow-hidden rounded-xl bg-white text-[#2f3237] shadow-[0_24px_60px_rgba(0,0,0,.3)]">
            <div className="flex items-center border-b border-[#e6e9ee] px-[22px] py-4">
              <div className="flex flex-col gap-0.5">
                <b className="text-lg font-semibold">{t("title", { order: clip.order })}</b>
                <span className="text-[12.5px] text-[#6b7079]">{t("subtitle")}</span>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label={t("close")}
                className="ml-auto border-0 bg-transparent text-[22px] text-[#8a93a3] hover:text-[#2f3237]"
              >
                ×
              </button>
            </div>

            <div className="flex min-h-0 flex-1">
              <aside className="flex flex-[0_0_340px] flex-col gap-3.5 overflow-y-auto border-r border-[#eef0f3] bg-[#fafbfc] px-[18px] py-4">
                <div
                  className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-[linear-gradient(135deg,#1b2b4d,#34558c)] bg-cover bg-center"
                  style={previewUrl ? { backgroundImage: `url("${previewUrl}")` } : undefined}
                >
                  <span className="flex size-11 items-center justify-center rounded-full bg-white/90">
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
                      <path d="M8 5v14l11-7z" fill="#0a3fb8" />
                    </svg>
                  </span>
                </div>
                <div className="flex flex-col gap-[3px]">
                  <b className="text-sm font-semibold">
                    {t("clipHead", { order: clip.order, start: formatTime(clip.startTime), end: formatTime(clip.endTime) })}
                  </b>
                  <span className="text-xs text-[#6b7079]">
                    {t("clipSub", { duration: formatTime(Math.max(0, clip.endTime - clip.startTime)) })}
                  </span>
                </div>
                <div className="flex flex-col gap-2 border-t border-[#eef0f3] pt-3">
                  <div className="flex items-center">
                    <b className="flex-1 text-[13px] font-semibold">{t("clipDetails")}</b>
                    {onEditClipDetails && !readOnly ? (
                      <button
                        type="button"
                        onClick={onEditClipDetails}
                        className="border-0 bg-transparent p-0 text-[12.5px] font-semibold text-[#1f5ce0]"
                      >
                        {t("edit")}
                      </button>
                    ) : null}
                  </div>
                  <span className="text-xs leading-[1.45] text-[#6b7079]">{t("clipDetailsHint")}</span>
                  <div className="flex flex-col gap-1.5 text-[13px]">
                    <span className="break-words">
                      <span className="text-[#6b7079]">{t("titleLine")}</span>
                      {exportedTitle}
                    </span>
                    <span className="line-clamp-4 break-words">
                      <span className="text-[#6b7079]">{t("descriptionLine")}</span>
                      {exportedDescription}
                    </span>
                    <span className="break-words">
                      <span className="text-[#6b7079]">{t("tagsLine")}</span>
                      {meta.tags.length ? meta.tags.join(", ") : t("none")}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col gap-2 border-t border-[#eef0f3] pt-3">
                  <b className="text-[13px] font-semibold">{t("posters")}</b>
                  {posters.length ? (
                    <div className="grid grid-cols-3 gap-1.5">
                      {posters.map((p) => {
                        const src =
                          p.kind === "upload"
                            ? p.previewUrl
                            : clipUrl.trim() && channelId.trim()
                              ? buildThumbnailUrl(clipUrl, p.timeSeconds, channelId)
                              : undefined;
                        return src ? (
                          <img key={p.id} src={src} alt="" loading="lazy" className="aspect-video w-full rounded-md object-cover" />
                        ) : (
                          <span key={p.id} className="aspect-video rounded-md bg-[#e6e9ee]" />
                        );
                      })}
                    </div>
                  ) : (
                    <span className="text-xs text-[#6b7079] italic">{t("noPosters")}</span>
                  )}
                  {posters.length ? <span className="text-xs text-[#6b7079]">{t("postersHint")}</span> : null}
                </div>
              </aside>

              <section className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
                <div className="flex items-center gap-2.5">
                  <b className="text-[15px] font-semibold">{t("destinations", { count })}</b>
                  <span className="flex-1 text-[12.5px] text-[#6b7079]">{t("destinationsHint")}</span>
                  {readOnly ? null : (
                    <button
                      type="button"
                      onClick={() => setPickerOpen(true)}
                      disabled={!status}
                      className="h-9 rounded-lg border border-[#c9d3e6] bg-white px-3.5 text-[13px] font-semibold text-[#1f5ce0] disabled:opacity-50"
                    >
                      {t("addDestination")}
                    </button>
                  )}
                </div>

                {readOnly ? (
                  <p className="m-0 rounded-md border border-[#e6e9ee] bg-[#f6f7f9] px-3 py-2 text-xs text-[#555b63]">{t("readOnly")}</p>
                ) : null}

                {statusError ? (
                  <p className="m-0 flex items-center gap-2 rounded-md border border-[#f3c7c7] bg-[#fdecec] px-3 py-2 text-xs text-[#b42328]">
                    <span className="flex-1">{t("loadError", { error: statusError })}</span>
                    <button type="button" onClick={() => void loadStatus()} className="border-0 bg-transparent p-0 font-semibold text-[#1f5ce0]">
                      {t("retry")}
                    </button>
                  </p>
                ) : null}

                {statusLoading && !status ? <p className="m-0 text-[13px] text-[#6b7079]">{t("loading")}</p> : null}

                {status && count === 0 ? (
                  <div className="flex flex-col items-center gap-2.5 rounded-[10px] border border-dashed border-[#c4cad3] p-9 text-center text-[#6b7079]">
                    <b className="font-semibold text-[#2f3237]">{t("emptyTitle")}</b>
                    <span className="text-[13px]">{t("emptyHint")}</span>
                    {readOnly ? null : (
                      <button
                        type="button"
                        onClick={() => setPickerOpen(true)}
                        className="h-[38px] rounded-lg border-0 bg-[#1f5ce0] px-4 font-semibold text-white"
                      >
                        {t("addDestination")}
                      </button>
                    )}
                  </div>
                ) : null}

                {rows.map((r) => (
                  <DestinationCard
                    key={r.dest.key}
                    account={r.account}
                    dest={r.dest}
                    fields={r.fields}
                    open={openKey === r.dest.key}
                    upload={r.upload}
                    readOnly={readOnly}
                    onToggle={() => setOpenKey((k) => (k === r.dest.key ? "" : r.dest.key))}
                    onRemove={() => setDestinations((prev) => prev.filter((d) => d.key !== r.dest.key))}
                    onChange={(field, value) => updateValue(r.dest.key, field, value)}
                    onReset={() => setDestinations((prev) => prev.map((d) => (d.key === r.dest.key ? { ...d, values: {} } : d)))}
                  />
                ))}
              </section>
            </div>

            <div className="flex items-center gap-3 border-t border-[#e6e9ee] px-[22px] py-3.5">
              <span className="flex-1 text-[13px]" style={{ color: invalidCount ? "#b42328" : "#555b63" }}>
                {footNote}
              </span>
              <button type="button" onClick={handleClose} className="h-10 rounded-lg border border-[#d5d9e0] bg-white px-4 font-medium">
                {readOnly ? t("close") : t("cancel")}
              </button>
              {readOnly || !onSave ? null : (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={invalidCount > 0 || !status}
                  className="h-10 rounded-lg border-0 bg-[#1f5ce0] px-[18px] font-semibold text-white disabled:cursor-not-allowed disabled:bg-[#c9d3de]"
                >
                  {count ? t("save", { count }) : t("saveNone")}
                </button>
              )}
            </div>

            {pickerOpen ? (
              <DestinationPicker
                accounts={accounts}
                platforms={platforms.filter((p) => accounts.some((a) => a.platform === p))}
                selected={destinations.map((d) => d.key)}
                onCancel={() => setPickerOpen(false)}
                onApply={applyPicker}
              />
            ) : null}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function EditorSyndicationModal(props: EditorSyndicationModalProps) {
  return (
    <I18nextProvider i18n={vodEditorI18n}>
      <EditorSyndicationModalBody {...props} />
    </I18nextProvider>
  );
}
