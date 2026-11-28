import type { EditorSubClip } from "@/types/editor";
import { normalizeEditorSubtitleSettings } from "@/types/editor";
import {
  WHISPER_SOURCE_LANGUAGE_OPTIONS,
  type WhisperLanguageCode,
} from "@/types/editor-whisper-languages";
import type { TenantDto } from "@/services/tenant-bff.service";
import { clipSubtitleGenerateEnabled, reconcileBurnInAfterLocaleChange } from "@/utils/editor-subclip-subtitles";
import {
  selectedDubbingLanguageCodes,
  tenantAvailableDubbingLanguages,
  tenantDubbingEnabled,
} from "@/utils/tenant-dubbing-defaults";
import {
  selectedSubtitleLanguageCodes,
  tenantAvailableLanguages,
  tenantNewsButtonEnabled,
} from "@/utils/tenant-subtitle-defaults";

/** Languages chosen in the clip AI dialog. Empty means that service stays off at encode. */
export interface ClipAiSelection {
  stt: string[];
  article: string[];
  subtitles: string[];
  dubbing: string[];
}

function normalizeCodes(codes: string[] | undefined, allowAuto: boolean): string[] {
  const out: string[] = [];
  for (const raw of codes ?? []) {
    const code = String(raw || "")
      .trim()
      .toLowerCase();
    if (!code || (!allowAuto && code === "auto") || out.includes(code)) continue;
    out.push(code);
  }
  return out;
}

function flagMap(pool: string[], selected: string[]): Record<string, boolean> {
  const want = new Set(normalizeCodes(selected, false));
  const out: Record<string, boolean> = {};
  for (const code of pool) out[code] = want.has(code);
  for (const code of want) if (out[code] === undefined) out[code] = true;
  return out;
}

function asWhisper(code: string): WhisperLanguageCode | null {
  const hit = WHISPER_SOURCE_LANGUAGE_OPTIONS.find((o) => o.code === code);
  return hit ? hit.code : null;
}

/** Current clip AI flags, so the dialog opens on what encode will use. */
export function clipAiSelectionFromClip(clip: EditorSubClip): ClipAiSelection {
  const stored = clip.speechToTextLocales;
  let stt: string[] = [];
  if (stored && typeof stored === "object") {
    stt = Object.entries(stored)
      .filter(([, on]) => on === true)
      .map(([code]) => code);
  } else if (normalizeEditorSubtitleSettings(clip.subtitleSettings).transcribeSpeakerDiarization) {
    stt = ["auto"];
  }
  return {
    stt,
    article:
      clip.transcriptNewsGenerateEnabled === true ? selectedSubtitleLanguageCodes(clip.newsLocales) : [],
    subtitles: clipSubtitleGenerateEnabled(clip) ? selectedSubtitleLanguageCodes(clip.subtitleLocales) : [],
    dubbing: clip.dubbingEnabled === true ? selectedDubbingLanguageCodes(clip.dubbingLocales) : [],
  };
}

/**
 * Write the dialog selection onto the clip fields the encode spec already reads.
 * A service hidden by Admin is left as it was.
 */
export function applyClipAiSelection(
  clip: EditorSubClip,
  selection: ClipAiSelection,
  tenant: TenantDto | null | undefined,
): EditorSubClip {
  const sttEnabled = tenantNewsButtonEnabled(tenant);
  const newsEnabled = sttEnabled;
  const subtitlesEnabled = tenant?.subtitlesEnabled !== false;
  const dubbingEnabled = tenantDubbingEnabled(tenant);

  const next: EditorSubClip = { ...clip };
  const pool = tenantAvailableLanguages(tenant);

  if (subtitlesEnabled) {
    const subtitleLocales = flagMap(pool, selection.subtitles);
    const merged = reconcileBurnInAfterLocaleChange(clip, subtitleLocales);
    const on = selectedSubtitleLanguageCodes(merged.subtitleLocales).length > 0;
    next.subtitleGenerateEnabled = on;
    next.subtitleMode = on;
    next.subtitleLocales = merged.subtitleLocales;
    next.burnInEnabled = on ? merged.burnInEnabled : false;
    next.subtitleSettings = merged.subtitleSettings ?? clip.subtitleSettings;
  }

  if (newsEnabled) {
    const newsLocales = flagMap(pool, selection.article);
    next.newsLocales = newsLocales;
    next.transcriptNewsGenerateEnabled = selectedSubtitleLanguageCodes(newsLocales).length > 0;
  }

  if (dubbingEnabled) {
    const dubbingLocales = flagMap(tenantAvailableDubbingLanguages(tenant), selection.dubbing);
    next.dubbingLocales = dubbingLocales;
    next.dubbingEnabled = selectedDubbingLanguageCodes(dubbingLocales).length > 0;
    next.dubbingSourceLanguage = clip.dubbingSourceLanguage || "auto";
  }

  if (sttEnabled) {
    const stt = normalizeCodes(selection.stt, true);
    const speechToTextLocales: Record<string, boolean> = {};
    for (const code of stt) speechToTextLocales[code] = true;
    next.speechToTextLocales = speechToTextLocales;
    const settings = normalizeEditorSubtitleSettings(next.subtitleSettings);
    const concrete = stt.filter((code) => code !== "auto");
    const single = concrete.length === 1 ? asWhisper(concrete[0]) : null;
    const needsTranscript =
      stt.length > 0 ||
      next.subtitleGenerateEnabled === true ||
      next.transcriptNewsGenerateEnabled === true ||
      next.dubbingEnabled === true;
    next.subtitleSettings = {
      ...settings,
      transcribeSpeakerDiarization: needsTranscript,
      whisperSourceLanguage: stt.length > 0 && single ? single : stt.length > 0 ? "auto" : settings.whisperSourceLanguage,
    };
  }

  return next;
}
