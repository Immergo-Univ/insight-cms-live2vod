import { useTranslation } from "react-i18next";
import { WHISPER_SOURCE_LANGUAGE_OPTIONS, whisperLanguageLabel } from "@/types/editor-whisper-languages";
import type { AiServiceKey } from "@/types/ai-credits";

/** Clip-row encode options shown inside each AI card. Values come from the clip, seeded by tenant defaults. */
export interface VodAiClipSetup {
  transcriptNewsGenerateEnabled: boolean;
  newsLocales: Record<string, boolean>;
  subtitleGenerateEnabled: boolean;
  subtitleLocales: Record<string, boolean>;
  burnInAvailable: boolean;
  burnInEnabled: boolean;
  burnInLanguage: string;
  dubbingGenerateEnabled: boolean;
  dubbingSourceLanguage: string;
  dubbingLocales: Record<string, boolean>;
  onTranscriptNewsGenerate: (enabled: boolean) => void;
  onNewsLocale: (code: string, on: boolean) => void;
  onSubtitleGenerate: (enabled: boolean) => void;
  onSubtitleLocale: (code: string, on: boolean) => void;
  onBurnIn: (enabled: boolean, language: string) => void;
  onDubbingGenerate: (enabled: boolean) => void;
  onDubbingSource: (language: string) => void;
  onDubbingLocale: (code: string, on: boolean) => void;
}

function CheckRow({
  checked,
  label,
  disabled,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-[13px] text-[#2f3237]">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

export function VodAiClipSetupFields({ service, setup }: { service: AiServiceKey; setup: VodAiClipSetup }) {
  const { t } = useTranslation("vodAi");
  const newsCodes = Object.keys(setup.newsLocales);
  const subtitleCodes = Object.keys(setup.subtitleLocales);
  const dubbingCodes = Object.keys(setup.dubbingLocales);

  if (service === "stt") {
    return (
      <div className="px-3.5 pb-2">
        <CheckRow
          checked={setup.transcriptNewsGenerateEnabled}
          label={t("clipSetup.generateTranscript")}
          onChange={setup.onTranscriptNewsGenerate}
        />
      </div>
    );
  }

  if (service === "article") {
    return (
      <div className="flex flex-col gap-2 px-3.5 pb-2">
        <CheckRow
          checked={setup.transcriptNewsGenerateEnabled}
          label={t("clipSetup.generateNews")}
          onChange={setup.onTranscriptNewsGenerate}
        />
        {setup.transcriptNewsGenerateEnabled && newsCodes.length > 0 ? (
          <div className="flex flex-col gap-1.5 pl-6">
            <p className="text-xs font-medium text-[#6b7079]">{t("clipSetup.newsLanguages")}</p>
            {newsCodes.map((code) => (
              <CheckRow
                key={code}
                checked={setup.newsLocales[code] !== false}
                label={whisperLanguageLabel(code)}
                onChange={(on) => setup.onNewsLocale(code, on)}
              />
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  if (service === "subtitles") {
    const burnOn = setup.subtitleGenerateEnabled && setup.burnInEnabled;
    return (
      <div className="flex flex-col gap-2 px-3.5 pb-2">
        <CheckRow
          checked={setup.subtitleGenerateEnabled}
          label={t("clipSetup.generateSubtitles")}
          onChange={setup.onSubtitleGenerate}
        />
        {setup.subtitleGenerateEnabled && subtitleCodes.length > 0 ? (
          <div className="flex flex-col gap-1.5 pl-6">
            <p className="text-xs font-medium text-[#6b7079]">{t("clipSetup.subtitleLanguages")}</p>
            {subtitleCodes.map((code) => (
              <CheckRow
                key={code}
                checked={setup.subtitleLocales[code] === true}
                label={whisperLanguageLabel(code)}
                onChange={(on) => setup.onSubtitleLocale(code, on)}
              />
            ))}
          </div>
        ) : null}
        {setup.burnInAvailable ? (
          <div className="flex flex-col gap-2 border-t border-[#f0f2f5] pt-2">
            <CheckRow
              checked={burnOn}
              disabled={!setup.subtitleGenerateEnabled}
              label={t("clipSetup.burnIn")}
              onChange={(on) => setup.onBurnIn(on, setup.burnInLanguage)}
            />
            {burnOn ? (
              <label className="flex flex-col gap-1 pl-6 text-xs font-medium text-[#6b7079]">
                {t("clipSetup.burnInLanguage")}
                <select
                  value={setup.burnInLanguage}
                  onChange={(e) => setup.onBurnIn(true, e.target.value)}
                  className="h-8 rounded-md border border-[#d5d9e0] bg-white px-2 text-[13px] text-[#2f3237]"
                >
                  {(subtitleCodes.length ? subtitleCodes : [setup.burnInLanguage]).map((code) => (
                    <option key={code} value={code}>
                      {whisperLanguageLabel(code)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-3.5 pb-2">
      <CheckRow
        checked={setup.dubbingGenerateEnabled}
        label={t("clipSetup.generateDubbing")}
        onChange={setup.onDubbingGenerate}
      />
      {setup.dubbingGenerateEnabled ? (
        <>
          <label className="flex flex-col gap-1 pl-6 text-xs font-medium text-[#6b7079]">
            {t("clipSetup.sourceLanguage")}
            <select
              value={setup.dubbingSourceLanguage || "auto"}
              onChange={(e) => setup.onDubbingSource(e.target.value)}
              className="h-8 rounded-md border border-[#d5d9e0] bg-white px-2 text-[13px] text-[#2f3237]"
            >
              {WHISPER_SOURCE_LANGUAGE_OPTIONS.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {dubbingCodes.length > 0 ? (
            <div className="flex flex-col gap-1.5 pl-6">
              <p className="text-xs font-medium text-[#6b7079]">{t("clipSetup.dubbingLanguages")}</p>
              {dubbingCodes.map((code) => (
                <CheckRow
                  key={code}
                  checked={setup.dubbingLocales[code] === true}
                  label={whisperLanguageLabel(code)}
                  onChange={(on) => setup.onDubbingLocale(code, on)}
                />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
