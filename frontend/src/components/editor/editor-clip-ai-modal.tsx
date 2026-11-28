import { I18nextProvider } from "react-i18next";
import { Dialog, Modal, ModalOverlay } from "@/components/application/modals/modal";
import { VodAiPanel } from "@/components/vod-ai/vod-ai-panel";
import type { VodAiClipSetup } from "@/components/vod-ai/vod-ai-clip-setup";
import { VodAiWorkspace } from "@/components/vod-ai/vod-ai-workspace";
import vodAiI18n from "@/i18n/vod-ai-i18n";
import { useTenantSettings } from "@/providers/tenant-settings-provider";
import type { AiRunOptions } from "@/types/ai-credits";
import type { EditorSubClip, EditorSubtitleSettings } from "@/types/editor";
import type { InsightVodDocument } from "@/types/insight-vod";
import { mergeDubbingLocalesWithTenantPool, selectedDubbingLanguageCodes, tenantAvailableDubbingLanguages, tenantDubbingEnabled } from "@/utils/tenant-dubbing-defaults";
import {
  buildDefaultNewsLocales,
  mergeSubtitleLocalesWithTenantPool,
  selectedSubtitleLanguageCodes,
  tenantAvailableLanguages,
  tenantNewsButtonEnabled,
} from "@/utils/tenant-subtitle-defaults";
import { clipDubbingEnabled } from "@/utils/editor-subclip-dubbing";
import {
  clipSubtitleGenerateEnabled,
  clipTranscriptNewsGenerateEnabled,
  resolveClipBurnInLanguage,
} from "@/utils/editor-subclip-subtitles";
import type { WhisperLanguageCode } from "@/types/editor-whisper-languages";
import { normalizeEditorSubtitleSettings } from "@/types/editor";

const EMPTY_CREDITS_RATES = { stt: 0, article: 0, subtitles: 0, dubbing: 0 };

function optionsFromTenant(tenant: ReturnType<typeof useTenantSettings>["tenant"]): AiRunOptions {
  const news = tenantNewsButtonEnabled(tenant);
  const subtitles = tenant?.subtitlesEnabled !== false;
  const dubbing = tenantDubbingEnabled(tenant);
  const langs = tenantAvailableLanguages(tenant);
  const dubLangs = tenantAvailableDubbingLanguages(tenant);
  return {
    durationSec: 0,
    creditsPerMinute: EMPTY_CREDITS_RATES,
    enabled: { stt: news, article: news, subtitles, dubbing },
    languages: {
      stt: ["auto", ...langs],
      article: langs,
      subtitles: langs,
      dubbing: dubLangs,
    },
  };
}

interface EditorClipAiModalProps {
  clip: EditorSubClip;
  vodGuid: string | null;
  onClose: () => void;
  onSetTranscriptNews: (clipId: string, enabled: boolean) => void;
  onNewsLocales: (clipId: string, newsLocales: Record<string, boolean>) => void;
  onSaveSubtitles: (
    clipId: string,
    payload: { generateEnabled: boolean; subtitleLocales: Record<string, boolean> },
  ) => void;
  onSaveBurn: (
    clipId: string,
    payload: { burnInEnabled: boolean; burnInLanguage: string; settings: EditorSubtitleSettings },
  ) => void;
  onSaveDubbing: (
    clipId: string,
    payload: {
      dubbingEnabled: boolean;
      sourceLanguage: WhisperLanguageCode;
      dubbingLocales: Record<string, boolean>;
    },
  ) => void;
}

function EditorClipAiModalBody({
  clip,
  vodGuid,
  onClose,
  onSetTranscriptNews,
  onNewsLocales,
  onSaveSubtitles,
  onSaveBurn,
  onSaveDubbing,
}: EditorClipAiModalProps) {
  const { tenant, burnInButtonEnabled, tenantDefaultSubtitleSettings } = useTenantSettings();
  const subtitleLocales = mergeSubtitleLocalesWithTenantPool(clip.subtitleLocales, tenant);
  const newsLocales = clip.newsLocales ?? buildDefaultNewsLocales(tenant);
  const dubbingLocales = mergeDubbingLocalesWithTenantPool(clip.dubbingLocales, tenant);
  const burnLanguage = resolveClipBurnInLanguage({ ...clip, subtitleLocales });

  const clipSetup: VodAiClipSetup = {
    transcriptNewsGenerateEnabled: clipTranscriptNewsGenerateEnabled(clip),
    newsLocales,
    subtitleGenerateEnabled: clipSubtitleGenerateEnabled(clip),
    subtitleLocales,
    burnInAvailable: burnInButtonEnabled && tenant?.subtitlesEnabled !== false,
    burnInEnabled: clip.burnInEnabled === true,
    burnInLanguage: burnLanguage,
    dubbingGenerateEnabled: clipDubbingEnabled(clip),
    dubbingSourceLanguage: clip.dubbingSourceLanguage || "auto",
    dubbingLocales,
    onTranscriptNewsGenerate: (enabled) => onSetTranscriptNews(clip.id, enabled),
    onNewsLocale: (code, on) => onNewsLocales(clip.id, { ...newsLocales, [code]: on }),
    onSubtitleGenerate: (enabled) => {
      let next = subtitleLocales;
      if (enabled && selectedSubtitleLanguageCodes(subtitleLocales).length === 0) {
        next = Object.fromEntries(Object.keys(subtitleLocales).map((code) => [code, true]));
      }
      onSaveSubtitles(clip.id, { generateEnabled: enabled, subtitleLocales: next });
    },
    onSubtitleLocale: (code, on) => {
      const next = { ...subtitleLocales, [code]: on };
      const any = selectedSubtitleLanguageCodes(next).length > 0;
      onSaveSubtitles(clip.id, { generateEnabled: any && clipSubtitleGenerateEnabled(clip), subtitleLocales: next });
    },
    onBurnIn: (enabled, language) => {
      const base = clip.subtitleSettings ?? tenantDefaultSubtitleSettings;
      onSaveBurn(clip.id, {
        burnInEnabled: enabled && clipSubtitleGenerateEnabled(clip),
        burnInLanguage: language,
        settings: normalizeEditorSubtitleSettings({ ...base, burnInLanguage: language }),
      });
    },
    onDubbingGenerate: (enabled) => {
      let next = dubbingLocales;
      if (enabled && selectedDubbingLanguageCodes(dubbingLocales).length === 0) {
        next = Object.fromEntries(Object.keys(dubbingLocales).map((code) => [code, true]));
      }
      onSaveDubbing(clip.id, {
        dubbingEnabled: enabled,
        sourceLanguage: (clip.dubbingSourceLanguage || "auto") as WhisperLanguageCode,
        dubbingLocales: next,
      });
    },
    onDubbingSource: (language) =>
      onSaveDubbing(clip.id, {
        dubbingEnabled: clipDubbingEnabled(clip),
        sourceLanguage: language as WhisperLanguageCode,
        dubbingLocales,
      }),
    onDubbingLocale: (code, on) => {
      const next = { ...dubbingLocales, [code]: on };
      onSaveDubbing(clip.id, {
        dubbingEnabled: clipDubbingEnabled(clip) && selectedDubbingLanguageCodes(next).length > 0,
        sourceLanguage: (clip.dubbingSourceLanguage || "auto") as WhisperLanguageCode,
        dubbingLocales: next,
      });
    },
  };

  const emptyVod: InsightVodDocument = {
    _id: clip.id,
    guid: vodGuid || "",
    title: clip.title,
    content: [],
    news: [],
    transcript: [],
  };

  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable>
      <Modal className="max-w-[1240px]">
        <Dialog aria-label="AI on this clip" className="mx-4 flex w-full justify-center outline-hidden sm:mx-auto">
          <div className="relative max-h-[88dvh] w-full overflow-y-auto rounded-xl bg-white shadow-xl">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="absolute top-3 right-4 z-10 px-2 py-1 text-2xl leading-none text-[#8a93a3] hover:text-[#2f3237]"
            >
              ×
            </button>
            {vodGuid ? (
              <VodAiWorkspace vodGuid={vodGuid} clipSetup={clipSetup} />
            ) : (
              <div className="p-4">
                <VodAiPanel
                  vod={emptyVod}
                  runs={[]}
                  options={optionsFromTenant(tenant)}
                  credits={null}
                  orders={[]}
                  canRun={false}
                  clipSetup={clipSetup}
                  onRun={async () => false}
                  onOpenEditor={() => undefined}
                  onBuyCredits={() => undefined}
                  onCancelOrder={() => undefined}
                />
              </div>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function EditorClipAiModal(props: EditorClipAiModalProps) {
  return (
    <I18nextProvider i18n={vodAiI18n}>
      <EditorClipAiModalBody {...props} />
    </I18nextProvider>
  );
}
