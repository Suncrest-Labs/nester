import {
  getAccessToken,
  getOrCreateDeviceFingerprint,
  setAccessToken,
  clearTokens,
} from "@/lib/auth/token-store";
import { setLastRequestId } from "@/lib/observability/request-id";

/**
 * Typed API client for the Nester Go backend.
 *
 * All routes under /api/v1/ require a Bearer JWT. The token is read from the
 * canonical token store (lib/auth/token-store) on every request so it always
 * reflects the current login state without needing to thread it through
 * props/context. Access tokens are short-lived (minutes); a 401 triggers a
 * single transparent refresh-and-retry so the short lifetime stays invisible
 * to callers.
 */

// ── Helpers ───────────────────────────────────────────────────────────────────

function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL;
  }
  // Use relative URL for browser (to leverage Next.js rewrites)
  // Use absolute URL for server-side
  return typeof window === "undefined"
    ? "http://localhost:8080/api/v1"
    : "/api/v1";
}

const API_BASE = getApiBase();

/** @deprecated import getAccessToken from "@/lib/auth/token-store" instead. */
export function getStoredToken(): string {
  return getAccessToken();
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ApiEnvelope<T> = {
  success: boolean;
  data: T;
  error?: { code?: string; message: string };
};

// Single-flight guard: concurrent 401s share one in-flight /auth/refresh
// call. Without this, N concurrent requests hitting a stale access token
// would each attempt to rotate the refresh token, and the server's reuse
// detection would treat the losers as token theft and kill the session.
let refreshInFlight: Promise<{ access_token: string }> | null = null;

async function refreshTokens(): Promise<{ access_token: string }> {
  if (!refreshInFlight) {
    refreshInFlight = performRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function performRefresh(): Promise<{ access_token: string }> {
  // The refresh token itself is an httpOnly cookie set by the server — this
  // client never reads or sends it explicitly; `credentials: "include"`
  // makes the browser attach it (and store the rotated one from the
  // response) automatically.
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_fingerprint: getOrCreateDeviceFingerprint(),
      }),
    });
  } catch {
    // Network failure — the refresh token was never actually rejected, so
    // don't tear down the session over a transient connectivity blip.
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Could not reach the server to refresh the session",
    );
  }

  setLastRequestId(res.headers.get("X-Request-ID"));

  const body = await res.text();
  let json: ApiEnvelope<{ access_token: string }> | null = null;
  if (body.trim()) {
    try {
      json = JSON.parse(body) as ApiEnvelope<{ access_token: string }>;
    } catch {
      json = null;
    }
  }

  if (res.status === 401 || res.status === 403) {
    // The refresh token itself was rejected (expired, reused, revoked,
    // device mismatch) — this is a genuine end of session.
    clearTokens();
    throw new ApiError(
      res.status,
      json?.error?.code ?? "SESSION_EXPIRED",
      json?.error?.message ?? "Session expired, please sign in again",
    );
  }

  if (!res.ok || !json?.success) {
    // 5xx / malformed response — transient. The refresh token may still be
    // valid, so preserve the local session rather than forcing a re-login;
    // let the caller (reactive retry or the proactive-refresh timer) try
    // again.
    throw new ApiError(
      res.status,
      json?.error?.code ?? "REFRESH_UNAVAILABLE",
      json?.error?.message ?? "Could not refresh the session, please try again",
    );
  }

  setAccessToken(json.data.access_token);
  return json.data;
}

export async function apiRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  return apiFetch<T>(path, init);
}

async function apiFetch<T>(
  path: string,
  init?: RequestInit & { skipAuth?: boolean; _isRetry?: boolean },
): Promise<T> {
  const headers: Record<string, string> = {
    // Omit Content-Type for FormData bodies (e.g. KYC document uploads) so
    // the browser sets `multipart/form-data; boundary=...` itself — setting
    // it manually here would drop the boundary and the server couldn't
    // parse the multipart body.
    ...(typeof FormData !== "undefined" && init?.body instanceof FormData
      ? {}
      : { "Content-Type": "application/json" }),
    ...(init?.headers as Record<string, string>),
  };

  if (!init?.skipAuth) {
    const token = getAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    // Needed so /auth/verify, /auth/logout(-all) can set/clear the httpOnly
    // refresh cookie via Set-Cookie — harmless for every other route.
    credentials: "include",
    ...init,
    headers,
  });

  setLastRequestId(res.headers.get("X-Request-ID"));

  // A 401 on an authenticated request means the access token expired (it's
  // short-lived by design) — transparently refresh once and retry, rather
  // than surfacing a spurious failure to the caller.
  if (res.status === 401 && !init?.skipAuth && !init?._isRetry) {
    try {
      await refreshTokens();
    } catch (refreshErr) {
      throw refreshErr instanceof ApiError
        ? refreshErr
        : new ApiError(
            401,
            "SESSION_EXPIRED",
            "Session expired, please sign in again",
          );
    }
    return apiFetch<T>(path, { ...init, _isRetry: true });
  }

  // Handle non-JSON or empty responses
  const body = await res.text();
  let json: ApiEnvelope<T> | null = null;

  if (body.trim()) {
    try {
      json = JSON.parse(body) as ApiEnvelope<T>;
    } catch {
      if (!res.ok) {
        throw new ApiError(
          res.status,
          "INVALID_RESPONSE",
          `API returned a non-JSON response`,
        );
      }
    }
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code ?? "UNKNOWN",
      json?.error?.message ??
        `API error ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`,
    );
  }

  if (!json?.success) {
    throw new ApiError(
      res.status,
      json?.error?.code ?? "UNKNOWN",
      json?.error?.message ?? `API error ${res.status}`,
    );
  }

  return json.data as T;
}

// ── Domain types ──────────────────────────────────────────────────────────────

export interface ApiVault {
  id: string;
  user_id: string;
  contract_address: string;
  total_deposited: string;
  current_balance: string;
  currency: string;
  status: "active" | "paused" | "closed";
  yield_earned: string;
  fees_paid: string;
  soft_capacity?: string;
  last_synced_at?: string;
  allocations?: ApiAllocation[];
  created_at: string;
  updated_at: string;
}

export interface ApiAllocation {
  id: string;
  vault_id: string;
  protocol: string;
  amount: string;
  apy: string;
  status: string;
  allocated_at: string;
  updated_at?: string;
}

export interface ApiUser {
  id: string;
  wallet_address: string;
  display_name: string;
  created_at: string;
  updated_at: string;
}

export interface ApiPerformanceSummary {
  vault_id: string;
  current_balance: number;
  total_deposited: number;
  total_yield: number;
  roi_pct: number;
  apy_7d: number;
  apy_30d: number;
  apy_90d: number;
  snapshot_count: number;
}

export interface ApiPerformanceSnapshot {
  id: string;
  vault_id: string;
  balance: number;
  apy: number;
  recorded_at: string;
}

/** One day's average realized APY for a protocol, in percent (12.4 = 12.4%). */
export interface ApiProtocolYieldPoint {
  date: string;
  apy: number;
}

export interface ApiProtocolYieldSeries {
  protocol: string;
  points: ApiProtocolYieldPoint[];
}

/** GET /analytics/protocols/comparison */
export interface ApiProtocolComparison {
  period: "30d" | "90d";
  protocols: ApiProtocolYieldSeries[];
}

/**
 * GET /analytics/me — the connected user's portfolio analytics.
 *
 * The Go backend serializes monetary fields as strings to preserve decimal
 * precision; rates and percentages are plain numbers. Callers convert the
 * string amounts with `Number(...)` at the point of display.
 */
export interface ApiUserAnalytics {
  daily_snapshots: {
    date: string;
    total_balance_usd: string;
    yield_earned_usd: string;
  }[];
  vault_monthly_yield: {
    vault_id: string;
    vault_name: string;
    month: string;
    yield_usd: string;
  }[];
  current_allocation: {
    protocol: string;
    allocation_pct: number;
    balance_usd: string;
    apy: number;
  }[];
  performance_metrics: {
    total_yield_earned: string;
    yield_change_pct: number;
    best_vault_name: string;
    best_vault_apy: number;
    average_apy: number;
    total_deposited: string;
    total_withdrawn: string;
    net_position: string;
  };
  vaults: {
    id: string;
    name: string;
    balance_usd: string;
    apy: number;
    yield_earned: string;
    lock_period_days: number;
  }[];
}

export interface ApiTransaction {
  id: string;
  vault_id: string;
  type: "deposit" | "withdrawal";
  amount: string;
  currency: string;
  tx_hash: string;
  created_at: string;
}

// Auth types
export interface ChallengeResponse {
  challenge: string;
}

// The refresh token is never present here — the server sets it as an
// httpOnly cookie instead (see lib/auth/token-store.ts).
export interface TokenResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

export interface SessionView {
  id: string;
  device_fingerprint: string;
  user_agent?: string;
  ip_address?: string;
  created_at: string;
  last_active_at: string;
  absolute_expires_at: string;
  is_current: boolean;
}

// ── API surface ───────────────────────────────────────────────────────────────

export const api = {
  /** Challenge / verify wallet login, session refresh + device management */
  auth: {
    requestChallenge: (walletAddress: string) =>
      apiFetch<ChallengeResponse>("/auth/challenge", {
        method: "POST",
        body: JSON.stringify({ wallet_address: walletAddress }),
        skipAuth: true,
      }),

    verify: (walletAddress: string, signature: string, challenge: string) =>
      apiFetch<TokenResponse>("/auth/verify", {
        method: "POST",
        body: JSON.stringify({
          wallet_address: walletAddress,
          signature,
          challenge,
          device_fingerprint: getOrCreateDeviceFingerprint(),
        }),
        skipAuth: true,
      }),

    /** Manually trigger a refresh; apiFetch already does this transparently on 401. */
    refresh: () => refreshTokens(),

    logout: () => apiFetch<void>("/auth/logout", { method: "POST" }),

    logoutAll: () =>
      apiFetch<{ revoked_count: number }>("/auth/logout-all", {
        method: "POST",
      }),

    listSessions: () => apiFetch<{ sessions: SessionView[] }>("/auth/sessions"),

    revokeSession: (id: string) =>
      apiFetch<void>(`/auth/sessions/${id}`, { method: "DELETE" }),
  },

  /** User lookups */
  users: {
    getByWallet: (address: string) =>
      apiFetch<ApiUser>(`/users/wallet/${address}`),

    getById: (id: string) => apiFetch<ApiUser>(`/users/${id}`),

    register: (walletAddress: string, displayName: string) =>
      apiFetch<ApiUser>("/users", {
        method: "POST",
        body: JSON.stringify({
          wallet_address: walletAddress,
          display_name: displayName,
        }),
        skipAuth: true,
      }),
  },

  /** Vault CRUD */
  vaults: {
    list: (userId?: string) =>
      apiFetch<ApiVault[]>(userId ? `/vaults?userId=${userId}` : "/vaults"),

    getById: (vaultId: string) => apiFetch<ApiVault>(`/vaults/${vaultId}`),

    getAllocations: (vaultId: string) =>
      apiFetch<ApiAllocation[]>(`/vaults/${vaultId}/allocations`),

    create: (contractAddress: string, currency: string) =>
      apiFetch<ApiVault>("/vaults", {
        method: "POST",
        body: JSON.stringify({ contract_address: contractAddress, currency }),
      }),
  },

  /** Performance metrics */
  performance: {
    getSummary: (vaultId: string) =>
      apiFetch<ApiPerformanceSummary>(`/vaults/${vaultId}/performance`),

    getHistory: (vaultId: string, period = "30d") =>
      apiFetch<ApiPerformanceSnapshot[]>(
        `/vaults/${vaultId}/performance/history?period=${period}`,
      ),

    getApy: (vaultId: string) =>
      apiFetch<Record<string, number>>(`/vaults/${vaultId}/performance/apy`),
  },

  /** Cross-protocol analytics */
  analytics: {
    /**
     * The connected user's portfolio analytics over a date range. Resolves the
     * user from the session token — no user id is passed. `from`/`to` are
     * YYYY-MM-DD and default server-side (last 30 days) when omitted.
     */
    getMine: (params: { from?: string; to?: string } = {}) => {
      const query = new URLSearchParams();
      if (params.from) query.set("from", params.from);
      if (params.to) query.set("to", params.to);
      const qs = query.toString();
      return apiFetch<ApiUserAnalytics>(`/analytics/me${qs ? `?${qs}` : ""}`);
    },

    /** Daily realized APY per protocol over the last 30 or 90 days. */
    getProtocolComparison: (period: "30d" | "90d" = "90d") =>
      apiFetch<ApiProtocolComparison>(
        `/analytics/protocols/comparison?period=${period}`,
      ),
  },
};
