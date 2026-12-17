import type { Metadata } from "next";
import YieldHarvestHistoryPage from "./client-page";

export const metadata: Metadata = {
    title: "Yield Harvest History",
    description: "Every yield harvest across your Nester vaults.",
};

export default function Page() {
    return <YieldHarvestHistoryPage />;
}
