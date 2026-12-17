import type { Metadata } from "next";
import Home from "./client-page";

export const metadata: Metadata = {
    title: "Home",
    description: "Connect a Stellar wallet to start saving and earning yield with Nester.",
};

export default function Page() {
    return <Home />;
}
