import type { Metadata } from "next";
import SavingsPage from "./client-page";

export const metadata: Metadata = {
    title: "Savings",
    description: "Your Nester savings goals.",
};

export default function Page() {
    return <SavingsPage />;
}
