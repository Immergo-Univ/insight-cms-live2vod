import { Router } from "express";
import { resolveTenant } from "../services/auth.service.js";
import {
  listJobsForTenant,
  getJob,
  updateJob,
  resolveJobVodGuid,
  findJobByVodGuid,
} from "../services/vod-jobs.store.js";
import { startBackgroundVodJob, requestCancelJob, anyDubbingEnabled } from "../services/vod-encode-runner.service.js";
import { cancelLocalAiRunJob } from "../services/vod-ai-local-runner.service.js";
import { listTenantVodMp4s } from "../services/vod-s3.service.js";
import { backfillWhisperTranscriptByJobId } from "../services/whisper-transcript-backfill.service.js";
import {
  trySyncInsightVodTranscriptAndNews,
  findInsightVodByGuid,
  updateInsightVodAiByGuid,
  mapInsightNewsToJobFields,
  mapInsightTranscriptToJobFields,
} from "../services/insight-vod.service.js";
import { assertTenantHasCredits } from "../services/tenant-credits.service.js";
import { getAiRunOptions, listAiRunsForVod, startAiRun } from "../services/vod-ai-runs.service.js";
import { getRequestTenantId } from "../utils/tenant-cipher.js";

export const vodRouter = Router();

function getTenantId(req) {
  return getRequestTenantId(req);
}

/**
 * True when the job will consume AI credits (STT / news / dubbing).
 * @param {object} [spec]
 */
function specRequestsAi(spec) {
  if (!spec || typeof spec !== "object") return false;
  if (spec.realtimeTranscribeOnly === true) return true;
  if (spec.transcribeGenerateNews === true) return true;
  if (anyDubbingEnabled(spec)) return true;
  const rootSubs = spec.subtitles;
  if (rootSubs && typeof rootSubs === "object" && rootSubs.enabled === true) return true;
  if (Array.isArray(spec.clips) && spec.clips.some((c) => c?.subtitles?.enabled === true)) return true;
  return false;
}

const AI_WORK_PHASES = new Set([
  "transcribing",
  "extracting_audio",
  "burning_subtitles",
  "generating_news",
  "dubbing",
]);

/**
 * Services this encode spec asked the post-encode pipeline to produce.
 * @param {object | null | undefined} spec
 * @returns {Array<"stt"|"article"|"subtitles"|"dubbing">}
 */
function orderedAiServices(spec) {
  if (!spec || typeof spec !== "object") return [];
  /** @type {string[]} */
  const subtitleLangs = Array.isArray(spec.subtitleLanguages)
    ? spec.subtitleLanguages.map((code) => String(code || "").trim()).filter(Boolean)
    : [];
  if (subtitleLangs.length === 0 && Array.isArray(spec.clips)) {
    for (const clip of spec.clips) {
      const locales = clip?.subtitles?.subtitleLocales;
      if (!locales || typeof locales !== "object") continue;
      for (const [code, on] of Object.entries(locales)) {
        if (on === true && code) subtitleLangs.push(code);
      }
    }
  }
  const news = spec.transcribeGenerateNews === true;
  const dubbing = anyDubbingEnabled(spec);
  const stt =
    spec.transcribeSpeakerDiarization !== false &&
    (subtitleLangs.length > 0 || news || dubbing || spec.transcribeSpeakerDiarization === true);
  /** @type {Array<"stt"|"article"|"subtitles"|"dubbing">} */
  const services = [];
  if (stt) services.push("stt");
  if (subtitleLangs.length > 0 || (spec.subtitles && spec.subtitles.enabled === true)) services.push("subtitles");
  if (news) services.push("article");
  if (dubbing) services.push("dubbing");
  return services;
}

/**
 * @param {string} phase
 * @param {Array<"stt"|"article"|"subtitles"|"dubbing">} ordered
 */
function servicesForAiPhase(phase, ordered) {
  const want = new Set(ordered);
  /** @type {Array<"stt"|"article"|"subtitles"|"dubbing">} */
  const processing = [];
  if (phase === "transcribing" || phase === "extracting_audio" || phase === "burning_subtitles") {
    if (want.has("stt")) processing.push("stt");
    if (want.has("subtitles")) processing.push("subtitles");
  } else if (phase === "generating_news") {
    if (want.has("article")) processing.push("article");
    if (want.has("stt")) processing.push("stt");
  } else if (phase === "dubbing") {
    if (want.has("dubbing")) processing.push("dubbing");
  }
  const queued = ordered.filter((service) => !processing.includes(service));
  return { processing, queued };
}

const ENCODE_STATUSES = new Set(["queued", "processing", "uploading", "cancelling"]);
/** Immergo leaves phase at "encoding" after it marks the job completed, before AI is reported. */
const WAITING_PHASES = new Set(["queued", "encoding", "uploading"]);
const AI_WAIT_MS = 45 * 60 * 1000;

/**
 * The AI page must not treat a reserved subtitle row as a finished file.
 * Those rows are inserted with `status: "pending"` and a future URL before the VTT exists.
 * @param {object | null | undefined} vod
 */
function vodForAiPage(vod) {
  if (!vod || typeof vod !== "object" || !Array.isArray(vod.content)) return vod;
  const content = vod.content.filter((item) => {
    if (!item || item.status !== "pending") return true;
    const types = Array.isArray(item.assetTypes) ? item.assetTypes : [];
    return !types.some((type) => /subtitle/i.test(String(type)));
  });
  if (content.length === vod.content.length) return vod;
  return { ...vod, content };
}

/**
 * Real AI output already on the Insight VOD. Subtitle rows inserted with the VOD stay `pending`
 * until the VTT file exists.
 * @param {object | null | undefined} vod
 * @returns {Set<string>}
 */
function finishedAiServices(vod) {
  const done = new Set();
  if (!vod) return done;
  if (Array.isArray(vod.transcript) && vod.transcript.some((row) => row && (row.text || row.languageCode))) done.add("stt");
  if (Array.isArray(vod.news) && vod.news.some((row) => row && row.languageCode)) done.add("article");
  const content = Array.isArray(vod.content) ? vod.content : [];
  const readySubs = content.some((item) => {
    if (!item || item.status === "pending") return false;
    const types = Array.isArray(item.assetTypes) ? item.assetTypes : [];
    return types.some((type) => /subtitle/i.test(String(type))) && item.downloadUrl;
  });
  if (readySubs) done.add("subtitles");
  return done;
}

/**
 * Ordered AI stays visible from encode start until the output lands or the wait window closes.
 * @param {import("../services/vod-jobs.store.js").VodJob} job
 * @param {object | null | undefined} [vod]
 */
function aiWorkForJob(job, vod) {
  const phase = String(job.phase || "");
  const status = String(job.status || "");
  const ordered = orderedAiServices(job.editorSpec);
  const done = finishedAiServices(vod);
  const pendingOrdered = ordered.filter((service) => !done.has(service));
  const phaseActive = AI_WORK_PHASES.has(phase);
  const encodeRunning = ENCODE_STATUSES.has(status) && !phaseActive && phase !== "ai_failed";
  let { processing, queued } = phaseActive
    ? servicesForAiPhase(phase, pendingOrdered)
    : encodeRunning
      ? { processing: [], queued: pendingOrdered }
      : { processing: [], queued: [] };
  if (
    processing.length === 0 &&
    queued.length === 0 &&
    pendingOrdered.length > 0 &&
    phase !== "ai_failed" &&
    status !== "failed" &&
    status !== "cancelled"
  ) {
    const updated = Date.parse(job.updatedAt || job.createdAt || "");
    const recent = Number.isFinite(updated) && Date.now() - updated < AI_WAIT_MS;
    if (recent && (ENCODE_STATUSES.has(status) || status === "completed" || WAITING_PHASES.has(phase))) {
      queued = pendingOrdered;
    }
  }
  processing = processing.filter((service) => !done.has(service));
  queued = queued.filter((service) => !done.has(service) && !processing.includes(service));
  return {
    active: processing.length > 0 || queued.length > 0,
    failed: phase === "ai_failed",
    phase,
    message: typeof job.message === "string" ? job.message : "",
    progress: Number(job.progress) || 0,
    processing,
    queued,
    ordered,
  };
}

/**
 * Keep polling after encode while ordered AI output is still missing.
 * @param {import("../services/vod-jobs.store.js").VodJob | null | undefined} job
 * @param {object | null | undefined} vod
 */
function jobAiWatch(job, vod) {
  if (!job) return false;
  const work = aiWorkForJob(job, vod);
  if (work.active || work.failed) return true;
  const updated = Date.parse(job.updatedAt || job.createdAt || "");
  if (!Number.isFinite(updated) || Date.now() - updated > 20 * 60 * 1000) return false;
  if (job.status !== "completed") return false;
  const content = Array.isArray(vod?.content) ? vod.content : [];
  const hasSubtitles = content.some((item) =>
    (item?.assetTypes || []).some((type) => /subtitle/i.test(String(type))),
  );
  if (work.ordered.includes("stt") && !(Array.isArray(vod?.transcript) && vod.transcript.length > 0)) return true;
  if (work.ordered.includes("article") && !(Array.isArray(vod?.news) && vod.news.length > 0)) return true;
  if (work.ordered.includes("subtitles") && !hasSubtitles) return true;
  return false;
}

/**
 * Minimal job metadata for the AI VOD page (never the source of truth for news/transcript).
 * @param {import("../services/vod-jobs.store.js").VodJob | null | undefined} job
 * @param {object | null | undefined} [vod]
 */
function jobSummaryForAiPage(job, vod) {
  if (!job) return null;
  const work = aiWorkForJob(job, vod);
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    phase: job.phase,
    message: typeof job.message === "string" ? job.message : null,
    jobKind: job.jobKind ?? null,
    editorClipId: job.editorClipId ?? null,
    vodGuid: resolveJobVodGuid(job) || null,
    outputUrl: job.outputUrl ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt ?? null,
    ai: {
      active: work.active,
      failed: work.failed,
      phase: work.phase,
      message: work.message,
      progress: work.progress,
      processing: work.processing,
      queued: work.queued,
    },
    aiWatch: jobAiWatch(job, vod),
  };
}

vodRouter.post("/jobs", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);

    const spec = req.body?.spec ?? req.body;
    if (!spec || typeof spec !== "object" || !spec.clipUrl) {
      return res.status(400).json({ error: "Body must include a VOD spec with clipUrl (send as { spec } or raw object)" });
    }

    const rawClipId = req.body?.editorClipId;
    const editorClipId =
      typeof rawClipId === "string" && rawClipId.trim().length > 0 ? rawClipId.trim() : undefined;

    if (specRequestsAi(spec)) {
      try {
        await assertTenantHasCredits(tenantId);
      } catch (creditErr) {
        const message = creditErr instanceof Error ? creditErr.message : String(creditErr);
        const status =
          creditErr && typeof creditErr === "object" && "status" in creditErr
            ? Number(/** @type {{ status?: number }} */ (creditErr).status) || 402
            : 402;
        return res.status(status).json({
          error: message,
          code:
            creditErr && typeof creditErr === "object" && "code" in creditErr
              ? String(/** @type {{ code?: string }} */ (creditErr).code || "NO_CREDITS")
              : "NO_CREDITS",
        });
      }
    }

    const jobId = await startBackgroundVodJob({
      tenantId,
      spec,
      clipUrlPreview: spec.clipUrl,
      editorClipId,
    });

    res.status(202).json({ jobId, status: "queued" });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});

vodRouter.get("/jobs", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId" });
    }
    await resolveTenant(tenantId);
    res.json({ jobs: await listJobsForTenant(tenantId) });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});

/**
 * AI page source of truth: Insight VOD by guid (+ optional linked Live2VOD job summary).
 * GET /api/vod/by-guid/:vodGuid
 */
vodRouter.get("/by-guid/:vodGuid", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);
    const vodGuid = String(req.params.vodGuid || "").trim();
    if (!vodGuid) {
      return res.status(400).json({ error: "Missing vodGuid" });
    }

    const vod = await findInsightVodByGuid(tenantId, vodGuid);
    if (!vod) {
      return res.status(404).json({ error: "VOD not found" });
    }

    const job = await findJobByVodGuid(tenantId, vodGuid);
    res.json({
      vod: vodForAiPage(vod),
      job: jobSummaryForAiPage(job, vod),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /not found/i.test(message) ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

/**
 * Save News / Transcript from AI page: Insight first, then mirror to Postgres job when linked.
 * PATCH /api/vod/by-guid/:vodGuid  body: { news?, transcript? }
 */
vodRouter.patch("/by-guid/:vodGuid", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);
    const vodGuid = String(req.params.vodGuid || "").trim();
    if (!vodGuid) {
      return res.status(400).json({ error: "Missing vodGuid" });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const hasNews = Object.prototype.hasOwnProperty.call(body, "news");
    const hasTranscript = Object.prototype.hasOwnProperty.call(body, "transcript");
    if (!hasNews && !hasTranscript) {
      return res.status(400).json({ error: "Body must include news and/or transcript" });
    }
    if (hasNews && !Array.isArray(body.news)) {
      return res.status(400).json({ error: "news must be an array" });
    }
    if (hasTranscript && !Array.isArray(body.transcript)) {
      return res.status(400).json({ error: "transcript must be an array" });
    }

    /** @type {Record<string, unknown>} */
    const updateOpts = { tenantId, vodGuid };
    if (hasNews) updateOpts.news = body.news;
    if (hasTranscript) updateOpts.transcript = body.transcript;

    const vod = await updateInsightVodAiByGuid(updateOpts);

    const job = await findJobByVodGuid(tenantId, vodGuid);
    /** @type {import("../services/vod-jobs.store.js").VodJob | null | undefined} */
    let refreshedJob = job;
    let postgresSyncError = null;

    if (job?.id) {
      try {
        /** @type {Record<string, unknown>} */
        const jobPatch = {};
        if (hasNews) {
          Object.assign(jobPatch, mapInsightNewsToJobFields(vod.news));
        }
        if (hasTranscript) {
          Object.assign(jobPatch, mapInsightTranscriptToJobFields(vod.transcript));
        }
        if (Object.keys(jobPatch).length > 0) {
          refreshedJob = await updateJob(job.id, jobPatch);
        }
      } catch (pgErr) {
        postgresSyncError = pgErr instanceof Error ? pgErr.message : String(pgErr);
        console.error(
          `[vod] Insight saved but Postgres mirror failed guid=${vodGuid} job=${job.id}: ${postgresSyncError}`,
        );
        return res.status(502).json({
          error: "Insight updated but Live2VOD job sync failed",
          detail: postgresSyncError,
          vod: vodForAiPage(vod),
          job: jobSummaryForAiPage(job, vod),
        });
      }
    }

    res.json({
      ok: true,
      vod: vodForAiPage(vod),
      job: jobSummaryForAiPage(refreshedJob, vod),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /not found/i.test(message) ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

/**
 * AI runs (Speech-to-text / News article) on this VOD + language options and rates.
 * GET /api/vod/by-guid/:vodGuid/ai-runs
 */
vodRouter.get("/by-guid/:vodGuid/ai-runs", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);
    const vodGuid = String(req.params.vodGuid || "").trim();
    if (!vodGuid) return res.status(400).json({ error: "Missing vodGuid" });
    const vod = await findInsightVodByGuid(tenantId, vodGuid);
    if (!vod) return res.status(404).json({ error: "VOD not found" });
    const [runs, options] = await Promise.all([
      listAiRunsForVod(tenantId, vodGuid),
      getAiRunOptions(tenantId, vod),
    ]);
    res.json({ runs, options });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});

/**
 * Start an AI run on this VOD.
 * POST /api/vod/by-guid/:vodGuid/ai-runs  body: { service: 'stt'|'article', languages: string[] }
 */
vodRouter.post("/by-guid/:vodGuid/ai-runs", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);
    const vodGuid = String(req.params.vodGuid || "").trim();
    if (!vodGuid) return res.status(400).json({ error: "Missing vodGuid" });
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const result = await startAiRun({
      tenantId,
      vodGuid,
      service: String(body.service || ""),
      languages: Array.isArray(body.languages) ? body.languages : [],
    });
    const runs = await listAiRunsForVod(tenantId, vodGuid);
    res.status(202).json({ ...result, runs });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = e && typeof e === "object" && "status" in e ? Number(/** @type {{ status?: number }} */ (e).status) || 400 : 400;
    const code = e && typeof e === "object" && "code" in e ? String(/** @type {{ code?: string }} */ (e).code || "") : "";
    res.status(status).json({ error: message, ...(code ? { code } : {}) });
  }
});

/**
 * Rebuild dash-prefixed transcript lines from diarized segments + speaker label map.
 * @param {object} di
 * @returns {string}
 */
function rebuildTranscriptTextFromDiarization(di) {
  if (!di || !Array.isArray(di.segments)) return "";
  const labels = di.speakerLabels && typeof di.speakerLabels === "object" && !Array.isArray(di.speakerLabels) ? di.speakerLabels : {};
  /** @param {string} id */
  const defaultName = (id) => {
    const x = String(id || "").trim();
    if (/^[A-Z]$/.test(x)) return `Speaker ${x}`;
    return x || "Speaker";
  };
  return di.segments
    .map((/** @type {{ speaker?: string, text?: string }} */ s) => {
      const id = String(s.speaker || "").trim() || "A";
      const custom = typeof labels[id] === "string" ? labels[id].trim() : "";
      const name = custom || defaultName(id);
      const line = String(s.text || "")
        .trim()
        .replace(/\s*\n\s*/g, " ");
      return `- ${name}: ${line}`;
    })
    .join("\n\n");
}

vodRouter.post("/jobs/:jobId/backfill-transcript", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);
    const { jobId } = req.params;
    const job = await getJob(jobId);
    if (!job || job.tenantId !== tenantId) {
      return res.status(404).json({ error: "Job not found" });
    }
    const result = await backfillWhisperTranscriptByJobId(jobId);
    if (!result.ok || !result.job?.transcriptText?.trim()) {
      return res.status(404).json({
        error: "No transcript artifacts found for this job",
        reason: result.reason,
        detail: result.detail,
        urls: result.urls,
      });
    }
    res.json({ ok: true, reason: result.reason, job: result.job });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});

vodRouter.patch("/jobs/:jobId", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId (query or x-tenant-id header)" });
    }
    await resolveTenant(tenantId);
    const { jobId } = req.params;
    const job = await getJob(jobId);
    if (!job || job.tenantId !== tenantId) {
      return res.status(404).json({ error: "Job not found" });
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const incomingLabels = body.transcriptSpeakerLabels;
    const hasLabels =
      incomingLabels && typeof incomingLabels === "object" && !Array.isArray(incomingLabels);
    const hasNewsBundle =
      body.transcriptNewsBundle !== undefined &&
      body.transcriptNewsBundle !== null &&
      typeof body.transcriptNewsBundle === "object" &&
      !Array.isArray(body.transcriptNewsBundle);

    if (!hasLabels && !hasNewsBundle) {
      return res.status(400).json({ error: "Body must include transcriptSpeakerLabels and/or transcriptNewsBundle" });
    }

    /** @type {Record<string, unknown>} */
    const patch = {};

    if (hasLabels) {
      const base = job.transcriptDiarization;
      if (!base || typeof base !== "object" || !Array.isArray(base.segments) || base.segments.length === 0) {
        return res.status(400).json({ error: "This job has no diarized transcript to edit" });
      }
      const prevLabels =
        base.speakerLabels && typeof base.speakerLabels === "object" && !Array.isArray(base.speakerLabels)
          ? base.speakerLabels
          : {};
      const di = {
        ...base,
        segments: base.segments,
        speakerLabels: { ...prevLabels, ...incomingLabels },
      };
      patch.transcriptDiarization = di;
      patch.transcriptText = rebuildTranscriptTextFromDiarization(di);
    }

    if (hasNewsBundle) {
      patch.transcriptNewsBundle = body.transcriptNewsBundle;
    }

    await updateJob(jobId, patch);
    const refreshed = await getJob(jobId);
    if (resolveJobVodGuid(refreshed)) {
      void trySyncInsightVodTranscriptAndNews(refreshed);
    }
    res.json({ ok: true, job: refreshed });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});

vodRouter.post("/jobs/:jobId/cancel", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId" });
    }
    await resolveTenant(tenantId);
    const { jobId } = req.params;
    const job = await getJob(jobId);
    if (!job || job.tenantId !== tenantId) {
      return res.status(404).json({ error: "Job not found" });
    }
    if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
      return res.json({ ok: true, job });
    }
    if (!cancelLocalAiRunJob(jobId)) requestCancelJob(jobId);
    await updateJob(jobId, {
      message: "Cancelling…",
      phase: "cancelling",
    });
    res.json({ ok: true, jobId });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});

vodRouter.get("/outputs", async (req, res) => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing tenantId" });
    }
    await resolveTenant(tenantId);
    const objects = await listTenantVodMp4s(tenantId);
    res.json({ objects });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    res.status(400).json({ error: message });
  }
});
