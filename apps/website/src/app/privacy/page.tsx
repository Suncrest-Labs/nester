import { Container } from "@/components/container";
import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How Nester handles data, the analytics provider we use, and the cookie-consent mechanism that controls it.",
  alternates: {
    canonical: "/privacy",
  },
};

// Flip this when the copy is reviewed and approved by the founders.
const LAST_UPDATED = "December 23, 2026";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,_rgba(15,23,42,0.9),_rgba(2,6,23,1)_60%)] text-white">
      <Container className="py-20 md:py-28">
        <div className="max-w-4xl">
          <p className="mb-4 text-xs font-semibold uppercase tracking-[0.28em] text-slate-400">
            Legal
          </p>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight md:text-6xl">
            Privacy Policy
          </h1>
          <p className="mt-6 max-w-2xl text-base leading-7 text-slate-300 md:text-lg">
            This policy explains what data the Nester website collects, which analytics provider
            we use, and how the cookie-consent banner lets you control analytics tracking.
          </p>
          <p className="mt-4 text-sm text-slate-400">Last updated {LAST_UPDATED}</p>

          {/* Draft notice — remove once the founders have reviewed the copy. */}
          <div className="mt-8 rounded-3xl border border-amber-400/25 bg-amber-400/10 p-6 md:p-8">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-amber-200">
              Draft for review
            </h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-200">
              This document is an unreviewed draft. The structure and links are in place, but the
              wording still needs founder and legal review before it can be relied upon.
            </p>
          </div>

          <section
            id="analytics"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Analytics we use</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              We use{" "}
              <a
                href="https://plausible.io"
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-300 hover:text-emerald-200"
              >
                Plausible Analytics
              </a>{" "}
              to understand aggregate traffic — for example, which pages are visited and where
              visitors come from. The script is loaded from{" "}
              <span className="font-mono text-emerald-300">plausible.io/js/script.js</span> and is
              configured for the domain{" "}
              <span className="font-mono text-emerald-300">nester.finance</span>.
            </p>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              The analytics script is only loaded{" "}
              <strong className="font-semibold text-white">after you opt in</strong>. Until you
              accept analytics cookies, no analytics request is made and no analytics data is
              collected.
            </p>
          </section>

          <section
            id="consent"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Cookies and consent</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              When you first visit the site, a cookie banner asks you to accept or deny analytics
              cookies, or to manage your preferences. Your choice is stored in a first-party
              cookie named{" "}
              <span className="font-mono text-emerald-300">nester-cookie-consent</span>, which
              holds a small JSON value describing your choices and expires after one year.
            </p>
            <ul className="mt-4 max-w-3xl space-y-3 pl-5 text-sm leading-6 text-slate-300 [&>li]:list-disc">
              <li>
                <strong className="font-semibold text-white">Necessary cookies</strong> — always
                on; required for the site to function (for example, remembering your consent
                choice itself).
              </li>
              <li>
                <strong className="font-semibold text-white">Analytics cookies</strong> — off by
                default; enabled only when you opt in, and they govern whether the Plausible
                script runs.
              </li>
            </ul>
            <p className="mt-4 max-w-3xl text-sm leading-6 text-slate-300">
              You can change your choice at any time by selecting{" "}
              <strong className="font-semibold text-white">Preferences</strong> in the site footer,
              which reopens the banner and the consent controls.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">What we collect</h2>
            <ul className="mt-4 max-w-3xl space-y-2 pl-5 text-sm leading-6 text-slate-300 [&>li]:list-disc">
              <li>
                <strong className="font-semibold text-white">Aggregate analytics</strong> —
                page views and referral sources, only after you opt in.
              </li>
              <li>
                <strong className="font-semibold text-white">On-chain data</strong> — public
                blockchain data such as wallet addresses and transactions, which is inherently
                public and outside our control.
              </li>
              <li>
                <strong className="font-semibold text-white">Local preferences</strong> — your
                cookie-consent choice, stored in your browser.
              </li>
            </ul>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">How we use and share data</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Analytics data is used solely to understand and improve the site. We do not sell
              your data. We share analytics data with our analytics provider (Plausible) as
              described above, and we may disclose information where required by law.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">Your choices</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              You can deny analytics cookies entirely, or withdraw consent later via{" "}
              <strong className="font-semibold text-white">Preferences</strong> in the footer.
              Withdrawing consent stops the analytics script from loading on your next visit. You
              can also clear cookies in your browser settings.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">Changes to this policy</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              We may update this policy from time to time. Material changes will be reflected in
              the &quot;Last updated&quot; date above.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">Contact</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Questions about this policy? Reach us through the{" "}
              <a
                href="https://github.com/Suncrest-Labs/nester"
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-300 hover:text-emerald-200"
              >
                Nester repository
              </a>
              . See also our{" "}
              <Link href="/terms" className="text-emerald-300 hover:text-emerald-200">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/risk" className="text-emerald-300 hover:text-emerald-200">
                Risk Disclosure
              </Link>
              .
            </p>
          </section>
        </div>
      </Container>
    </main>
  );
}
