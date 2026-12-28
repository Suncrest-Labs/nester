import { apiRequest } from "@/lib/api/client";

/** One row of the activity list, as the API returns it. */
export interface ActivityTransaction {
  id: string;
  timestamp: string;
  type: "Deposit" | "Withdrawal" | "Rebalance" | "Yield Earned";
  vaultName: string;
  amount: string;
  asset: string;
  status: "Confirmed" | "Pending" | "Failed";
  txHash?: string;
  shares?: string;
  sharePrice?: string;
}

/** The activity list answers with a bare cursor page, not the API envelope. */
export interface ActivityListResponse {
  data: ActivityTransaction[];
  nextCursor?: string | null;
  prevCursor?: string | null;
}

/** Totals for one asset over the whole filtered range, as exact decimal strings. */
export interface ActivityAssetSummary {
  asset: string;
  deposited: string;
  withdrawn: string;
  yield: string;
}

/**
 * GET /activity with the shared client, so an expired access token is
 * refreshed once and the request retried, and failures map to ApiError.
 */
export function listActivity(
  params: string | URLSearchParams,
  options: { signal?: AbortSignal } = {},
): Promise<ActivityListResponse> {
  const query = typeof params === "string" ? params : params.toString();
  return apiRequest<ActivityListResponse>(
    `/activity${query ? `?${query}` : ""}`,
    { signal: options.signal, raw: true },
  );
}

export const activityApi = {
  /** `query` takes the same filters as the activity list. */
  summary: (query: string) =>
    apiRequest<ActivityAssetSummary[]>(`/activity/summary${query ? `?${query}` : ""}`),
  list: listActivity,
};
