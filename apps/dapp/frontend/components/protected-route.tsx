"use client";

import type { ReactNode } from "react";
import { useRequireWallet } from "@/hooks/useRequireWallet";

interface ProtectedRouteProps {
    children: ReactNode;
    fallback?: ReactNode;
}

/**
 * ProtectedRoute is a client component that guards routes behind wallet connection.
 *
 * Features:
 * - Waits while a saved wallet session is being restored
 * - Once restore finishes without a wallet, redirects to "/?returnTo=<path>"
 * - Shows fallback content (loading spinner, etc.) while restoring or redirecting
 * - Prevents flash of empty content
 *
 * Usage:
 * ```tsx
 * export default function MyPage() {
 *   return (
 *     <ProtectedRoute>
 *       <YourPageContent />
 *     </ProtectedRoute>
 *   );
 * }
 * ```
 */
export function ProtectedRoute({
    children,
    fallback,
}: ProtectedRouteProps) {
    const { isConnected } = useRequireWallet();

    // While restoring or redirecting, show fallback or null
    if (!isConnected) {
        return fallback ?? null;
    }

    return children;
}
