import { getAccessToken } from "@/lib/auth/token-store";
import { apiRequest } from "@/lib/api/client";

export interface YieldPool {
  pool: string;
  project: string;
  symbol: string;
  apy: number;
  apyBase: number;
  apyReward: number;
  tvlUsd: number;
  apyPct7d: number | null;
  chain: string;
  riskScore: number;
}

export interface YieldMeta {
  stale: boolean;
  fetched_at?: string;
}

export interface YieldsResponse {
  data: YieldPool[];
  meta: YieldMeta;
}

export interface YieldBookmark {
  protocol_slug: string;
  apy: number;
  tvl_usd: number;
  symbol?: string;
  created_at: string;
}

export interface YieldHarvest {
  id: string;
  user_id: string;
  vault_id: string;
  amount: string;
  currency: string;
  protocol?: string;
  harvested_at: string;
  tx_hash?: string;
}

export interface ListYieldHarvestsResponse {
  items: YieldHarvest[];
  next_cursor: string;
}

export function protocolSlugFromProject(project: string): string {
  return project.toLowerCase().trim().replace(/\s+/g, "-");
}

export async function fetchYields(
  chain = "Stellar",
  limit = 50,
  sortBookmarks = false
): Promise<YieldsResponse> {
  const params = new URLSearchParams({
    chain,
    limit: String(limit),
  });
  if (sortBookmarks && getAccessToken()) {
    params.set("sort_bookmarks", "true");
  }
  const data = await apiRequest<YieldsResponse>(`/yields?${params}`);
  return data ?? { data: [], meta: { stale: false } };
}

export async function fetchYieldBookmarks(chain = "Stellar"): Promise<YieldBookmark[]> {
  const data = await apiRequest<YieldBookmark[]>(
    `/yields/bookmarks?chain=${encodeURIComponent(chain)}`,
  );
  return data ?? [];
}

export async function addYieldBookmark(protocolSlug: string): Promise<YieldBookmark> {
  return apiRequest<YieldBookmark>("/yields/bookmarks", {
    method: "POST",
    body: JSON.stringify({ protocol_slug: protocolSlug }),
  });
}

export async function removeYieldBookmark(protocolSlug: string): Promise<void> {
  await apiRequest<void>(`/yields/bookmarks/${encodeURIComponent(protocolSlug)}`, {
    method: "DELETE",
  });
}

export async function fetchYieldHarvests(
  cursor?: string,
  limit = 20,
  vaultId?: string
): Promise<ListYieldHarvestsResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
  });
  if (cursor) {
    params.set("cursor", cursor);
  }
  if (vaultId) {
    params.set("vault_id", vaultId);
  }
  const data = await apiRequest<ListYieldHarvestsResponse>(`/yields/harvests?${params}`);
  return data ?? { items: [], next_cursor: "" };
}
