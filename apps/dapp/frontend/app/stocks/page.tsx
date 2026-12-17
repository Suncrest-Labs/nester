import type { Metadata } from "next";
import StocksPage from "./client-page";

export const metadata: Metadata = {
    title: "Stocks",
    description: "Tokenized stock yield opportunities on Stellar.",
};

export default function Page() {
    return <StocksPage />;
}
