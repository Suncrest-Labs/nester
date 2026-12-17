import type { Metadata } from "next";
import YieldsPage from "./client-page";

export const metadata: Metadata = {
    title: "Yields",
    description: "Compare yield opportunities across Stellar protocols.",
};

export default function Page() {
    return <YieldsPage />;
}
