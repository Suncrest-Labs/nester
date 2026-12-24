import React from "react";
import { render, type RenderOptions } from "@testing-library/react";
import { LocaleProvider } from "@/context/locale-context";
import { SettingsProvider } from "@/context/settings-context";

function AllProviders({ children }: { children: React.ReactNode }) {
  return (
    <LocaleProvider>
      <SettingsProvider>{children}</SettingsProvider>
    </LocaleProvider>
  );
}

export function renderWithProviders(ui: React.ReactElement, options?: RenderOptions) {
  return render(ui, { wrapper: AllProviders, ...options });
}
