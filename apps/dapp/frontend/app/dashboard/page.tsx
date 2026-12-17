import type { Metadata } from "next";
import Dashboard from "./client-page";

export const metadata: Metadata = {
    title: "Dashboard",
    description: "Overview of your Nester balances, vaults and recent activity.",
};

export default function Page() {
    return <Dashboard />;
}
