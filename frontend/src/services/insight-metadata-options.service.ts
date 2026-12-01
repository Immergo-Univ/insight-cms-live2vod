import { httpClient } from "./http-client";

export interface InsightMetadataOption {
  id: string;
  title: string;
}

export type InsightMetadataOptionField =
  | "listClassification"
  | "genre"
  | "secondCategory"
  | "rating"
  | "featureCategory"
  | "trailer"
  | "iabCategory";

export interface InsightMetadataOptionsResponse {
  options: Partial<Record<InsightMetadataOptionField, InsightMetadataOption[]>>;
  errors: Partial<Record<InsightMetadataOptionField, string>>;
}

/** Select options for the clip details modal (Insight VOD Info tab relations + IAB list). */
export async function getInsightMetadataOptions(): Promise<InsightMetadataOptionsResponse> {
  const tenantId = httpClient.getTenantId();
  const bffClient = httpClient.getBffClient();
  const response = await bffClient.get<InsightMetadataOptionsResponse>("/insight-metadata-options", {
    params: { tenantId },
  });
  return response.data;
}
