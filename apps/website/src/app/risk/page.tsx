import { Container } from "@/components/container";
import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Risk Disclosure",
  description:
    "The key risks of using Nester: smart-contract, venue, stablecoin de-peg, and network (testnet/mainnet) risk.",
  alternates: {
    canonical: "/risk",
  },
};

// Flip this when the copy is reviewed and approved by the founders.
const LAST_UPDATED = "December 23, 2026";

export default function RiskPage() {
  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,_rgba(15,23,42,0.9),_rgba(2,6,23,1)_60%)] text-white">
      <Container className="py-20 md:py-28">
        <div className="max-w-4xl">
          <p className="mb-4 text-xs font-semibold uppercase tracking-[0.28em] text-slate-400">
            Legal
          </p>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight md:text-6xl">
            Risk Disclosure
          </h1>
          <p className="mt-6 max-w-2xl text-base leading-7 text-slate-300 md:text-lg">
            Nester moves real funds through smart contracts and third-party DeFi protocols.
            Depositing carries risk, including the risk of partial or total loss. Read this before
            you deposit.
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
            id="smart-contract-risk"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Smart-contract risk</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Nester&apos;s vaults, share tokens, allocation logic, and yield adapters are software.
              Software can contain bugs. A flaw in a contract — for example in deposit, withdraw,
              or rebalance accounting — could lead to loss or temporary freezing of funds. An
              external audit is being scheduled and has not yet completed; see the{" "}
              <Link href="/security" className="text-emerald-300 hover:text-emerald-200">
                Security &amp; Audit
              </Link>{" "}
              page for current status. Contracts may also be upgradeable through a timelock and
              admin controls; a compromise of those keys is a risk we work to mitigate.
            </p>
          </section>

          <section
            id="venue-risk"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Venue and counterparty risk</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Deposits are allocated to third-party DeFi protocols — currently{" "}
              <strong className="font-semibold text-white">Blend</strong>, a lending protocol on
              Stellar, accessed through Nester&apos;s yield adapters. These venues are outside our
              control. If a venue is exploited, paused, or becomes insolvent, or if its liquidity
              dries up, your funds may be delayed, reduced, or lost. Yield rates from these venues
              are variable and can fall — sometimes to zero.
            </p>
          </section>

          <section
            id="stablecoin-risk"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Stablecoin de-peg risk</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Nester uses stablecoins such as USDC and USDT. A stablecoin can lose its peg to the
              dollar (&quot;de-peg&quot;) because of issuer, reserve, redemption, or market stress.
              If a stablecoin you hold or that a venue holds de-pegs, the value of your position
              can fall below the amount you deposited, regardless of the protocol&apos;s
              performance.
            </p>
          </section>

          <section
            id="network-status"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Testnet vs mainnet status</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Deployments to Stellar <strong className="font-semibold text-white">testnet</strong>{" "}
              are for testing and use valueless assets — they are not a live product. Mainnet
              deposits open only once the audit is complete and a funded bug bounty is live; until
              then, treat anything outside mainnet as experimental. Always confirm which network
              your wallet is connected to before depositing.
            </p>
          </section>

          <section
            id="market-risk"
            className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8"
          >
            <h2 className="text-lg font-medium text-white">Market, rate, and network risk</h2>
            <ul className="mt-4 max-w-3xl space-y-2 pl-5 text-sm leading-6 text-slate-300 [&>li]:list-disc">
              <li>APY is an estimate, not a guarantee; returns can be lower or negative.</li>
              <li>
                Stellar network congestion, fees, or outages can delay deposits, withdrawals, and
                rebalances.
              </li>
              <li>
                You are responsible for your wallet, your keys, and the transactions you sign.
              </li>
            </ul>
          </section>

          <section className="mt-6 rounded-3xl border border-white/10 bg-white/5 p-6 backdrop-blur-sm md:p-8">
            <h2 className="text-lg font-medium text-white">Not financial advice</h2>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">
              Nothing here is financial, investment, legal, or tax advice. Only deposit what you
              can afford to lose, and do your own research. See also our{" "}
              <Link href="/terms" className="text-emerald-300 hover:text-emerald-200">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" className="text-emerald-300 hover:text-emerald-200">
                Privacy Policy
              </Link>
              .
            </p>
          </section>
        </div>
      </Container>
    </main>
  );
}
