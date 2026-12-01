import { useEffect, useState } from "react";
import {
  getInsightMetadataOptions,
  type InsightMetadataOptionsResponse,
} from "@/services/insight-metadata-options.service";

const EMPTY: InsightMetadataOptionsResponse = { options: {}, errors: {} };

/** Loads Insight metadata select options once the modal opens. */
export function useInsightMetadataOptions(enabled = true) {
  const [data, setData] = useState<InsightMetadataOptionsResponse>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getInsightMetadataOptions()
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load metadata options");
        setData(EMPTY);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { ...data, loading, error };
}
