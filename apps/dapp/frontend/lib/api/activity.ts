import { apiRequest } from "@/lib/api/client";

/** Totals for one asset over the whole filtered range, as exact decimal strings. */
export interface ActivityAssetSummary {
  asset: string;
  deposited: string;
  withdrawn: string;
  yield: string;
}

export const activityApi = {
  /** `query` takes the same filters as the activity list. */
  summary: (query: string) =>
    apiRequest<ActivityAssetSummary[]>(`/activity/summary${query ? `?${query}` : ""}`),
};
