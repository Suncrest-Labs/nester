"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api/client";

/**
 * Daily realized APY per protocol from the API. 90 days are fetched once;
 * the chart narrows to 30 days on the client.
 */
export function useProtocolComparison(enabled = true) {
    return useQuery({
        queryKey: ["analytics", "protocol-comparison", "90d"],
        queryFn: () => api.analytics.getProtocolComparison("90d"),
        enabled,
        staleTime: 5 * 60 * 1000,
    });
}
