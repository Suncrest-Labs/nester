"use client";

import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth-provider";
import { activityApi } from "@/lib/api/activity";

/** Per-asset activity totals for the given filters, whatever page is shown (#1821). */
export function useActivitySummary(filterQuery: string) {
  const { userId, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ["activity-summary", userId, filterQuery],
    queryFn: () => activityApi.summary(filterQuery),
    enabled: isAuthenticated,
  });
}
