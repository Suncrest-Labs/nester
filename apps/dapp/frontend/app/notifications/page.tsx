import type { Metadata } from "next";
import NotificationsPage from "./client-page";

export const metadata: Metadata = {
    title: "Notifications",
    description: "Your Nester notification center.",
};

export default function Page() {
    return <NotificationsPage />;
}
