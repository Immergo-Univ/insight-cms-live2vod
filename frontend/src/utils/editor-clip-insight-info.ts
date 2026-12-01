import type { EditorClipInsightInfo, EditorSubClip, EditorVodMetadata } from "@/types/editor";

const ID_LIST_KEYS = [
  "listClassification",
  "genre",
  "secondCategory",
  "rating",
  "featureCategory",
  "trailer",
  "cast",
] as const;
const TEXT_KEYS = ["longDescription", "iabCategory", "labelTitle", "customText"] as const;
const DATE_KEYS = ["airDate", "publishDate", "unpublishDate"] as const;
const BOOLEAN_KEYS = ["deleteAfterUnpublish", "nextEpisodeEnabled"] as const;

/** Drop empty values so the encode spec and Insight only receive what the user filled. */
export function cleanEditorClipInsightInfo(info: EditorClipInsightInfo | undefined): EditorClipInsightInfo {
  const out: EditorClipInsightInfo = {};
  if (!info) return out;
  for (const key of ID_LIST_KEYS) {
    const list = (info[key] ?? []).map((v) => String(v).trim()).filter(Boolean);
    if (list.length) out[key] = [...new Set(list)];
  }
  for (const key of TEXT_KEYS) {
    const value = info[key]?.trim();
    if (value) out[key] = value;
  }
  for (const key of DATE_KEYS) {
    const ms = info[key];
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) out[key] = ms;
  }
  for (const key of BOOLEAN_KEYS) {
    if (info[key] === true) out[key] = true;
  }
  return out;
}

/** Insight Info fields and syndication export flags for `clips[].metadata`. */
export function editorClipExtraMetadata(c: EditorSubClip): Partial<EditorVodMetadata> {
  return {
    ...cleanEditorClipInsightInfo(c.insightInfo),
    ...(c.syndicationExportTitle === false ? { syndicationExportTitle: false } : {}),
    ...(c.syndicationExportDescription === false ? { syndicationExportDescription: false } : {}),
  };
}
