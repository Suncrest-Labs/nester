import type { Metadata } from "next";
import HistoryPage from "./client-page";

export const metadata: Metadata = {
    title: "Transaction History",
    description: "Every deposit, withdrawal and yield event on your account.",
};

export default function Page() {
    return <HistoryPage />;
}
