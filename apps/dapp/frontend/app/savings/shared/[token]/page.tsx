import type { Metadata } from "next";
import SharedGoalPage from "./client-page";

export const metadata: Metadata = {
    title: "Shared Savings Goal",
    description: "A savings goal shared from Nester.",
};

export default function Page() {
    return <SharedGoalPage />;
}
