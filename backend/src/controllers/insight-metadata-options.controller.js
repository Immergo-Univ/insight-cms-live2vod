import { Router } from "express";
import { resolveTenant } from "../services/auth.service.js";
import { fetchInsightMetadataOptions } from "../services/insight-metadata-options.service.js";
import { getRequestTenantId } from "../utils/tenant-cipher.js";

export const insightMetadataOptionsRouter = Router();

/**
 * GET /api/insight-metadata-options
 * Options for the clip details modal (Insight VOD Info tab relations + IAB list).
 */
insightMetadataOptionsRouter.get("/", async (req, res) => {
  try {
    const tenantId = getRequestTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: "Missing required query parameter: tenantId" });
    }
    const { accountId, tenantId: resolvedTenantId } = await resolveTenant(tenantId);
    res.json(await fetchInsightMetadataOptions({ accountId, tenantId: resolvedTenantId }));
  } catch (error) {
    const status = error.response?.status || 500;
    const message = error.response?.data?.message || error.message;
    res.status(status).json({ error: message });
  }
});
