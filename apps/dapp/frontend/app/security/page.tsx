import type { Metadata } from "next";
import SecurityPage from "./client-page";

export const metadata: Metadata = {
    title: "Security",
    description: "The contracts Nester uses on your current network.",
};

export default function Page() {
    return <SecurityPage />;
}
