import { getSequelize } from "../db/sequelize.js";
import { isVodJobsPostgresEnabled } from "./vod-jobs-pg.repository.js";
import { getJob, mergeJobEditorSpec } from "./vod-jobs.store.js";
import { uploadVideoToFacebook } from "./tenant-syndication.service.js";
import { resolveFacebookPublishOptions } from "./social-account-settings.service.js";
import { getActiveAccountsForPublish } from "./tenant-syndication-accounts.service.js";
import { destinationPublishOptions, isSyndicationDestination } from "./syndication-destinations.util.js";
import { resolveJobSyndicationMp4Url } from "./encoder-output-url.service.js";
import { vodEncodeStdout } from "../utils/vod-encode-log.js";

function pickClipFromSpec(spec, editorClipId) {
  const clips = Array.isArray(spec?.clips) ? spec.clips : [];
  if (!clips.length) return null;
  const sid = String(editorClipId || "").trim();
  if (sid) {
    const found = clips.find(
      (c) => c && typeof c === "object" && String(/** @type {{ editorClientClipId?: string }} */ (c).editorClientClipId || "") === sid,
    );
    if (found) return /** @type {Record<string, unknown>} */ (found);
  }
  if (clips.length === 1 && clips[0] && typeof clips[0] === "object") return /** @type {Record<string, unknown>} */ (clips[0]);
  return null;
}

function specWithFacebookUploadPatch(spec, editorClipId, accountId, uploadPatch) {
  const base = spec && typeof spec === "object" && !Array.isArray(spec) ? { ...spec } : {};
  const clips = Array.isArray(base.clips) ? base.clips.map((c) => (c && typeof c === "object" ? { ...c } : c)) : [];
  const sid = String(editorClipId || "").trim();
  let idx = clips.findIndex(
    (c) => c && typeof c === "object" && String(/** @type {{ editorClientClipId?: string }} */ (c).editorClientClipId || "") === sid,
  );
  if (idx < 0 && clips.length === 1) idx = 0;
  if (idx < 0 || !clips[idx] || typeof clips[idx] !== "object") return base;
  const clip = { .../** @type {Record<string, unknown>} */ (clips[idx]) };
  const synd = {
    ...(clip.syndication && typeof clip.syndication === "object" && !Array.isArray(clip.syndication) ? clip.syndication : {}),
  };
  const fb = {
    ...(synd.facebook && typeof synd.facebook === "object" && !Array.isArray(synd.facebook) ? synd.facebook : {}),
  };
  const prevUploads =
    fb.uploads && typeof fb.uploads === "object" && !Array.isArray(fb.uploads) ? { ...fb.uploads } : {};
  const prevAccountUp =
    prevUploads[accountId] && typeof prevUploads[accountId] === "object" && !Array.isArray(prevUploads[accountId])
      ? prevUploads[accountId]
      : {};
  prevUploads[accountId] = { ...prevAccountUp, ...uploadPatch };
  fb.uploads = prevUploads;
  fb.upload = prevUploads[accountId];
  synd.facebook = fb;
  clip.syndication = synd;
  clips[idx] = clip;
  return { ...base, clips };
}

export async function tryFacebookSyndicationAfterJobCompleted(jobId) {
  if (!isVodJobsPostgresEnabled()) return;
  const job = await getJob(jobId);
  if (!job || job.status !== "completed") return;
  const spec = job.editorSpec && typeof job.editorSpec === "object" && !Array.isArray(job.editorSpec) ? job.editorSpec : null;
  if (!spec) return;

  const sequelize = getSequelize();
  if (!sequelize) return;
  const { Tenant } = sequelize.models;
  const tenantRow = await Tenant.findByPk(job.tenantId);
  if (!tenantRow) return;
  if (tenantRow.get({ plain: true }).syndicationFacebookEnabled !== true) return;

  const accounts = await getActiveAccountsForPublish(job.tenantId, "facebook");
  if (!accounts.length) return;

  const clip = pickClipFromSpec(spec, job.editorClipId || "");
  if (!clip) return;
  const synd = clip.syndication && typeof clip.syndication === "object" && !Array.isArray(clip.syndication) ? clip.syndication : {};
  const fb = synd.facebook && typeof synd.facebook === "object" && !Array.isArray(synd.facebook) ? synd.facebook : {};
  if (fb.enabled !== true) return;

  // Social upload APIs need a real MP4, not the HLS master (job.outputUrl). Derive the MP4 from
  // the generated content (at least one MP4 rendition is always produced).
  const videoUrl = await resolveJobSyndicationMp4Url(job);
  if (!videoUrl) {
    vodEncodeStdout(`facebook-syndication skip job=${jobId} reason=no_mp4_output`);
    return;
  }

  const meta = clip.metadata && typeof clip.metadata === "object" && !Array.isArray(clip.metadata) ? clip.metadata : {};
  const titleFromMeta =
    meta.syndicationExportTitle !== false && typeof meta.title === "string" ? meta.title.trim() : "";
  const descFromMeta =
    meta.syndicationExportDescription !== false && typeof meta.description === "string"
      ? meta.description.trim()
      : "";
  const opt = fb.options && typeof fb.options === "object" && !Array.isArray(fb.options) ? fb.options : {};
  const clipMeta = { title: titleFromMeta, description: descFromMeta };
  const uploadsMap =
    fb.uploads && typeof fb.uploads === "object" && !Array.isArray(fb.uploads) ? fb.uploads : {};

  for (const account of accounts) {
    const accountId = String(account.get("id"));
    if (!isSyndicationDestination(fb, accountId)) continue;
    const prevUp =
      uploadsMap[accountId] && typeof uploadsMap[accountId] === "object" && !Array.isArray(uploadsMap[accountId])
        ? uploadsMap[accountId]
        : fb.upload && typeof fb.upload === "object" && !Array.isArray(fb.upload) && accounts.length === 1
          ? fb.upload
          : {};
    if (prevUp.state === "published" || prevUp.state === "uploading") continue;

    await mergeJobEditorSpec(jobId, (prev) =>
      specWithFacebookUploadPatch(prev, job.editorClipId || "", accountId, {
        state: "uploading",
        message: "Uploading to Facebook…",
        updatedAt: new Date().toISOString(),
      }),
    );

    try {
      const publish = resolveFacebookPublishOptions(account.get("settings"), destinationPublishOptions(fb, opt, accountId), clipMeta);
      const result = await uploadVideoToFacebook({
        tenantId: job.tenantId,
        accountId,
        videoUrl,
        title: publish.title,
        description: publish.description,
      });
      await mergeJobEditorSpec(jobId, (prev) =>
        specWithFacebookUploadPatch(prev, job.editorClipId || "", accountId, {
          state: "published",
          message: "Published on Facebook",
          postId: result.postId,
          permalinkUrl: result.url,
          updatedAt: new Date().toISOString(),
        }),
      );
      vodEncodeStdout(`facebook-syndication ok job=${jobId} account=${accountId} postId=${result.postId}`);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      vodEncodeStdout(`facebook-syndication failed job=${jobId} account=${accountId} err=${m.slice(0, 400)}`);
      await mergeJobEditorSpec(jobId, (prev) =>
        specWithFacebookUploadPatch(prev, job.editorClipId || "", accountId, {
          state: "failed",
          message: "Facebook upload failed",
          error: m.slice(0, 2000),
          updatedAt: new Date().toISOString(),
        }),
      );
    }
  }
}
