import type { VodAiBackgroundWork } from "@/types/insight-vod";
import type { EditorStateJson } from "@/types/editor";
import type { VodJobRecord } from "@/types/vod-job";

const AI_WORK_PHASES = new Set([
  "transcribing",
  "extracting_audio",
  "burning_subtitles",
  "generating_news",
  "dubbing",
]);

const ENCODE_STATUSES = new Set(["queued", "processing", "uploading", "cancelling"]);
const WAITING_PHASES = new Set(["queued", "encoding", "uploading"]);
const AI_WAIT_MS = 45 * 60 * 1000;

type AiService = VodAiBackgroundWork["processing"][number];

function orderedFromSpec(spec: EditorStateJson | null | undefined): AiService[] {
  if (!spec) return [];
  const subtitleLangs = Array.isArray(spec.subtitleLanguages) ? spec.subtitleLanguages.filter(Boolean) : [];
  const news = spec.transcribeGenerateNews === true;
  const dubbing = (spec.dubbingLanguages?.length ?? 0) > 0 || spec.clips?.some((clip) => clip.dubbing?.enabled === true) === true;
  const stt =
    spec.transcribeSpeakerDiarization !== false &&
    (subtitleLangs.length > 0 || news || dubbing || spec.transcribeSpeakerDiarization === true);
  const services: AiService[] = [];
  if (stt) services.push("stt");
  if (subtitleLangs.length > 0 || spec.clips?.some((clip) => clip.subtitles?.enabled === true)) services.push("subtitles");
  if (news) services.push("article");
  if (dubbing) services.push("dubbing");
  return services;
}

function servicesForPhase(phase: string, ordered: AiService[]): { processing: AiService[]; queued: AiService[] } {
  const want = new Set(ordered);
  const processing: AiService[] = [];
  if (phase === "transcribing" || phase === "extracting_audio" || phase === "burning_subtitles") {
    if (want.has("stt")) processing.push("stt");
    if (want.has("subtitles")) processing.push("subtitles");
  } else if (phase === "generating_news") {
    if (want.has("article")) processing.push("article");
    if (want.has("stt")) processing.push("stt");
  } else if (phase === "dubbing" && want.has("dubbing")) {
    processing.push("dubbing");
  }
  return { processing, queued: processing.length > 0 ? ordered.filter((service) => !processing.includes(service)) : [] };
}

/** What the encode job is still producing, including AI that waits until the video encode finishes. */
export function aiBackgroundFromEncodeJob(job: VodJobRecord | null | undefined): VodAiBackgroundWork | null {
  if (!job) return null;
  const phase = String(job.phase || "");
  const ordered = orderedFromSpec(job.editorSpec);
  const phaseActive = AI_WORK_PHASES.has(phase);
  const encodeRunning = ENCODE_STATUSES.has(job.status) && !phaseActive && phase !== "ai_failed";
  let { processing, queued } = phaseActive
    ? servicesForPhase(phase, ordered)
    : encodeRunning
      ? { processing: [], queued: ordered }
      : { processing: [], queued: [] };
  if (processing.length === 0 && queued.length === 0 && ordered.length > 0 && phase !== "ai_failed" && job.status !== "failed" && job.status !== "cancelled") {
    const updated = Date.parse(job.updatedAt || job.createdAt || "");
    const recent = Number.isFinite(updated) && Date.now() - updated < AI_WAIT_MS;
    if (recent && (job.status === "completed" || WAITING_PHASES.has(phase))) queued = ordered;
  }
  if (processing.length === 0 && queued.length === 0 && phase !== "ai_failed") return null;
  return {
    active: processing.length > 0 || queued.length > 0,
    failed: phase === "ai_failed",
    phase,
    message: job.message || "",
    progress: Number(job.progress) || 0,
    processing,
    queued,
  };
}
