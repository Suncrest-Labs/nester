import type { Metadata } from "next";
import RenderErrorDiagnostic from "./client-page";

export const metadata: Metadata = {
    title: "Render Error Diagnostic",
    description: "Diagnostics route that verifies render-time error boundaries.",
};

export default function Page() {
    return <RenderErrorDiagnostic />;
}
