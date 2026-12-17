import type { Metadata } from "next";
import AnalyticsPage from "./client-page";

export const metadata: Metadata = {
    title: "Analytics",
    description: "Performance analytics for your Nester portfolio.",
};

export default function Page() {
    return <AnalyticsPage />;
}
