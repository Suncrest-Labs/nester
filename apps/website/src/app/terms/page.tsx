import { Container } from "@/components/container";
import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "The terms that govern your use of the Nester website and non-custodial savings protocol on Stellar.",
  alternates: {
    canonical: "/terms",
  },
};

// Flip this when the copy is reviewed and approved by the founders.
const LAST_UPDATED = "December 23, 2026";

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,_rgba(15,23,42,0.9),_rgba(2,6,23,1)_60%)] text-white">
      <Container className="py-20 md:py-28">
        <div className="max-w-4xl">
          <p className="mb-4 text-xs font-semibold uppercase tracking-[0.28em] text-slate-400">
            Legal
          </p>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight md:text-6xl">
            Terms of Service
          </h1>
          <p className="mt-6 max-w-2xl text-base leading-7 text-slate-300 md:text-lg">
            These terms govern your access to and use of the Nester website and the Nester
            non-custodial savings protocol on Stellar. By using the site or the protocol, you
            agree to them.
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

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">1. Acceptance of these terms</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              By accessing the Nester website or interacting with the Nester protocol, you confirm
              that you have read, understood, and agreed to be bound by these terms. If you do not
              agree, do not use the site or the protocol.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">2. Eligibility</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              You must be of legal age in your jurisdiction and legally permitted to use DeFi
              software and to hold and transact in stablecoins. Nester is not available to anyone
              subject to sanctions or resident where such use would be unlawful.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">3. Non-custodial software</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Nester is non-custodial. You retain control of your wallet and your keys at all
              times. We never take custody of your funds, and deposits are allocated to
              third-party protocols (such as Blend) through on-chain smart contracts. You are
              solely responsible for securing your wallet and for the transactions you sign.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">4. No financial advice</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Nothing on the site or in the protocol is financial, investment, legal, or tax
              advice. Any APY, TVL, or yield figure is an estimate and not a promise of
              performance. You are responsible for your own decisions — see our{" "}
              <Link href="/risk" className="text-emerald-300 hover:text-emerald-200">
                Risk Disclosure
              </Link>
              .
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">5. Acceptable use</h2>
            <ul className="mt-4 max-w-3xl space-y-2 pl-5 text-sm leading-6 text-slate-300 [&>li]:list-disc">
              <li>Do not use the site or protocol to break any applicable law or regulation.</li>
              <li>
                Do not attempt to disrupt, overload, or gain unauthorised access to the site,
                the API, or the smart contracts.
              </li>
              <li>
                Do not misrepresent your identity or misuse the service to harm other users.
              </li>
            </ul>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">6. Fees</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Protocol fees, network fees, and third-party protocol fees may apply to deposits,
              withdrawals, and rebalances. Current fee terms are described in the{" "}
              <Link href="/docs" className="text-emerald-300 hover:text-emerald-200">
                documentation
              </Link>
              . Network fees are set by the Stellar network and are outside our control.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">7. Intellectual property</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              The Nester name, logo, and site content are owned by Nester Protocol or its
              licensors. Open-source components are governed by their respective licenses. You may
              not use our marks without prior written permission.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">
              8. Disclaimers and limitation of liability
            </h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              The site and protocol are provided &quot;as is&quot; and &quot;as available&quot;
              without warranties of any kind. To the maximum extent permitted by law, Nester
              Protocol is not liable for any loss of funds, loss of profit, or indirect or
              consequential damages arising from your use of the site or protocol.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">9. Changes to these terms</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              We may update these terms from time to time. Material changes will be reflected in
              the &quot;Last updated&quot; date above. Continued use after a change means you
              accept the revised terms.
            </p>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">10. Contact</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Questions about these terms? Reach us through the{" "}
              <a
                href="https://github.com/Suncrest-Labs/nester"
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-300 hover:text-emerald-200"
              >
                Nester repository
              </a>
              .
            </p>
          </section>
        </div>
      </Container>
    </main>
  );
}
