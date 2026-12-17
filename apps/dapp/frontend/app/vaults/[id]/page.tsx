import type { Metadata } from "next";
import VaultDetailPage from "./client-page";

export const metadata: Metadata = {
    title: "Vault Details",
    description: "Allocation, utilization and returns for a Nester vault.",
};

export default function Page() {
    return <VaultDetailPage />;
}
