import type { Metadata } from "next";
import SettingsPage from "./client-page";

export const metadata: Metadata = {
    title: "Settings",
    description: "Manage your Nester preferences and account settings.",
};

export default function Page() {
    return <SettingsPage />;
}
