import type { Metadata } from "next";
import VaultsPage from "./client-page";

export const metadata: Metadata = {
    title: "Vaults",
    description: "Browse Nester vault markets, APYs and TVL.",
};

export default function Page() {
    return <VaultsPage />;
}
