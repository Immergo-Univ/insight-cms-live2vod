import axios from "axios";
import { readFileSync } from "node:fs";
import { config } from "../config.js";
import { getAuthToken } from "./auth.service.js";
import {
  getInsightEntityFindMeta,
  normalizeInsightEntityFindResults,
} from "../utils/insight-entity.util.js";

const PAGE_LIMIT = 100;
const MAX_PAGES = 20;

/**
 * Insight VOD "Info" relation fields (insight-entities shared vods.json): field key → entity type.
 * Trailer options are VODs with `vodType = trailer`.
 */
const RELATION_SOURCES = {
  listClassification: { entityType: "listClassification" },
  genre: { entityType: "genre" },
  secondCategory: { entityType: "secondCategory" },
  rating: { entityType: "rating" },
  featureCategory: { entityType: "featureCategory" },
  trailer: { entityType: "vods", extraFilter: "fields.vodType||$eq||trailer" },
};

/** Static IAB list copied from the Insight vods entity type (`iabCategory` options). */
const IAB_CATEGORIES = JSON.parse(
  readFileSync(new URL("../data/iab-categories.json", import.meta.url), "utf8"),
);

/**
 * @param {{ accountId: string, tenantId: string, entityType: string, extraFilter?: string }} opts
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function fetchEntityRows({ accountId, tenantId, entityType, extraFilter }) {
  const filter = [`accountId||$eq||${accountId}`, extraFilter].filter(Boolean).join(";");
  const url = `${config.insightApiBase}/cms/entity/${entityType}/find`;
  const authToken = await getAuthToken();
  const headers = {
    "x-tenant-id": tenantId,
    Authorization: `Bearer ${authToken}`,
    Accept: "application/json, text/plain, */*",
  };

  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await axios.get(url, {
      params: { filter, sort: "_id,DESC", limit: PAGE_LIMIT, page },
      headers,
    });
    const batch = normalizeInsightEntityFindResults(response.data);
    rows.push(...batch);
    const meta = getInsightEntityFindMeta(response.data);
    if (!meta || page >= meta.pageCount || batch.length < PAGE_LIMIT) break;
  }
  return rows;
}

/**
 * @param {Record<string, unknown>} row
 * @returns {{ id: string, title: string }}
 */
function mapOption(row) {
  const id = String(row._id || row.id || "");
  const title = row.title || row.name || row.label || id;
  return { id, title: String(title).trim() };
}

/**
 * Select options for every Insight VOD metadata field the clip details modal edits.
 * A failing entity returns an empty list plus an entry in `errors`, so one missing
 * entity type on a tenant does not block the whole form.
 *
 * @param {{ accountId: string, tenantId: string }} opts
 */
export async function fetchInsightMetadataOptions({ accountId, tenantId }) {
  const entries = await Promise.all(
    Object.entries(RELATION_SOURCES).map(async ([field, source]) => {
      try {
        const rows = await fetchEntityRows({ accountId, tenantId, ...source });
        return [field, rows.map(mapOption).filter((o) => o.id), null];
      } catch (e) {
        const message = e?.response?.data?.message || (e instanceof Error ? e.message : String(e));
        return [field, [], String(message)];
      }
    }),
  );

  /** @type {Record<string, Array<{ id: string, title: string }>>} */
  const options = {};
  /** @type {Record<string, string>} */
  const errors = {};
  for (const [field, list, error] of entries) {
    options[field] = list;
    if (error) errors[field] = error;
  }
  options.iabCategory = IAB_CATEGORIES.map((o) => ({ id: o.value, title: o.label }));
  return { options, errors };
}
