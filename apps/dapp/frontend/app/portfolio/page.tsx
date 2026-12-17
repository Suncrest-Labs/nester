import type { Metadata } from "next";
import PortfolioPage from "./client-page";

export const metadata: Metadata = {
    title: "Portfolio",
    description: "Your positions, allocation and returns across Nester vaults.",
};

export default function Page() {
    return <PortfolioPage />;
}
