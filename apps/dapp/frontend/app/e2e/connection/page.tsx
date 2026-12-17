import type { Metadata } from "next";
import ConnectionHarnessPage from "./client-page";

export const metadata: Metadata = {
    title: "Connection Harness",
    description: "WebSocket connection harness used by end-to-end tests.",
};

export default function Page() {
    return <ConnectionHarnessPage />;
}
