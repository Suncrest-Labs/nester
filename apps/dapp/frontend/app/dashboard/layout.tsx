import type { Metadata } from "next";

export const metadata: Metadata = {
    // Keep the root "%s · Nester" template alive for nested dashboard pages: a
    // plain string title here would drop it for every child route.
    title: {
        default: "Dashboard",
        template: "%s · Nester",
    },
    description: "Manage your Nester portfolio",
};

export default function DashboardLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    return <>{children}</>;
}
