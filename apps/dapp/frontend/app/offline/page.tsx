import type { Metadata } from "next";
import OfflinePage from "./client-page";

export const metadata: Metadata = {
    title: "Offline",
    description: "You are offline. Reconnect to keep using Nester.",
};

export default function Page() {
    return <OfflinePage />;
}
