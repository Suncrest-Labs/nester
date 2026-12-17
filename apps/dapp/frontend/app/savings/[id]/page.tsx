import type { Metadata } from "next";
import SavingsGoalDetailPage from "./client-page";

export const metadata: Metadata = {
    title: "Savings Goal",
    description: "Progress, deposits and milestones for a savings goal.",
};

export default function Page() {
    return <SavingsGoalDetailPage />;
}
