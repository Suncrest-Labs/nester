import type { Metadata } from "next";
import SavingsPage from "./client-page";

export const metadata: Metadata = {
    title: "Savings Planner",
    description: "Calculate your savings growth with compound interest.",
};

export default function Page() {
    return <SavingsPage />;
}
