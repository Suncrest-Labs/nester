"use client";

import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth-provider";
import { profileApi } from "@/lib/api/profile";

/**
 * Time zone saved in the user's profile, or undefined to use the browser's.
 *
 * "UTC" counts as not set: it is the API's default for every account, so
 * honouring it would show UTC to users who never chose it (#1818).
 */
export function useProfileTimeZone(): string | undefined {
  const { userId, isAuthenticated } = useAuth();
  const { data } = useQuery({
    queryKey: ["user-profile", userId],
    queryFn: profileApi.get,
    enabled: isAuthenticated,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const timeZone = data?.timezone;
  return timeZone && timeZone !== "UTC" ? timeZone : undefined;
}
