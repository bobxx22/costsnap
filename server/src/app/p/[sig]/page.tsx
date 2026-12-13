import { getSeekerGenesisTokens } from "@solana-mobile/skr-genesis-token";
import { address, createSolanaRpc } from "@solana/kit";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { fiatDecimals } from "@/lib/attestation";
import { readAttestation, sponsorAddresses, type ReadAttestation } from "@/lib/attestation-tx";
import { env, historyRpcUrl, solanaNetwork, solanaRpcUrl } from "@/lib/env";
import { cached, MINUTE, sharedCache } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { checkPayment, type PaymentCheck } from "@/lib/payment-check";
import { SAMPLE } from "@/lib/sample";
import { HashCheck } from "./hash-check";
import styles from "./proof.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CostSnap proof",
  description: "A receipt tied to its Solana payment at the market rate nearest the payment, signed by the wallet.",
  robots: { index: false },
};

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

function rpc() {
  try {
    return createSolanaRpc(solanaRpcUrl());
  } catch {
    return createSolanaRpc(solanaNetwork() === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com");
  }
}

/** Payments are always mainnet; proofs and signers follow the configured network. */
function mainnetTx(id: string) {
  return `https://explorer.solana.com/tx/${encodeURIComponent(id)}`;
}

function explorer(kind: "tx" | "address", id: string) {
  return `https://explorer.solana.com/${kind}/${encodeURIComponent(id)}${solanaNetwork() === "devnet" ? "?cluster=devnet" : ""}`;
}

function short(value: string, head = 6, tail = 6) {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

function money(value: number, currency: string) {
  const digits = fiatDecimals(currency);
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

function stepLabel(g: string) {
  return g === "1m" ? "1-minute price" : g === "5m" ? "5-minute price" : g === "hourly" ? "Hourly price" : "Daily price";
}

function utc(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

interface Checks {
  proof: ReadAttestation;
  payment: PaymentCheck | null;
  /** The signing wallet's Seeker Genesis Token, when it holds one. */
  seeker: { member: string } | null;
  checkedAt: string;
}

/** How long a proof's checks are reused: a confirmed proof and its payment do not change. */
const CHECKS_TTL = 10 * MINUTE;

function writtenByCostSnap(proof: ReadAttestation): boolean {
  const sponsors = sponsorAddresses(env("SOLANA_SPONSOR_SECRET"), env("SPONSOR_ADDRESSES"));
  return proof.feePayer !== null && sponsors.includes(proof.feePayer);
}

const signatureOk = (proof: ReadAttestation) => proof.signatureValid && proof.consistent && !proof.failed;

/** Reads the proof and checks its payment on chain. Throws only when the proof itself cannot be read. */
async function runChecks(sig: string): Promise<Checks> {
  const proof = await readAttestation(rpc(), sig);
  const checkedAt = new Date().toISOString();
  if (!proof.found || !proof.parsed) return { proof, payment: null, seeker: null, checkedAt };
  const a = proof.parsed;
  let payment: PaymentCheck | null = null;
  try {
    payment = await checkPayment(createSolanaRpc(historyRpcUrl()), a.payment, a.sample?.payer ?? a.signer, a.paid.symbol);
  } catch {
    payment = null;
  }
  // The signature proves control of the wallet; if that wallet holds a Seeker Genesis Token, the proof was signed
  // by the owner of a Seeker phone. Informational: no token is not a failure.
  let seeker: Checks["seeker"] = null;
  if (writtenByCostSnap(proof) && signatureOk(proof)) {
    try {
      const tokens = await getSeekerGenesisTokens(createSolanaRpc(historyRpcUrl()), address(a.signer), {
        abortSignal: AbortSignal.timeout(6000),
      });
      if (tokens[0]) seeker = { member: tokens[0].memberNumber.toString() };
    } catch {
      seeker = null;
    }
  }
  return { proof, payment, seeker, checkedAt };
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <h1 className={styles.title}>CostSnap proof</h1>
      <p className={styles.bad}>{children}</p>
    </main>
  );
}

export default async function ProofPage({ params }: { params: Promise<{ sig: string }> }) {
  const { sig } = await params;
  if (!SIGNATURE.test(sig)) notFound();

  // Checks already made are shown again for free; new lookups are limited per network, so nobody can spend the
  // server's chain reads by asking for page after page.
  const key = `proof-checks:${sig}`;
  if ((await sharedCache.get(key)) === undefined) {
    const limit = takeLocalLimit("proof", clientKey(await headers()));
    if (!limit.ok) return <Notice>{limit.error.message}</Notice>;
  }

  let checks: Checks;
  try {
    // Kept only once the proof is confirmed and its payment was read: a proof still landing is read again.
    checks = await cached(sharedCache, key, CHECKS_TTL, () => runChecks(sig), (c) => c.proof.blockTime !== null && c.payment !== null);
  } catch {
    return <Notice>Solana could not be reached. Reload the page in a minute.</Notice>;
  }
  const { proof, payment, seeker } = checks;

  if (!proof.found || !proof.parsed) {
    return (
      <main className={styles.page}>
        <h1 className={styles.title}>CostSnap proof</h1>
        <p className={styles.bad}>
          {proof.found ? "This transaction is not a CostSnap proof." : "No such transaction on Solana (yet). A new proof can take a few seconds to appear."}
        </p>
        <p className={styles.muted}>
          <a href={explorer("tx", sig)}>Open the transaction on Solana Explorer</a>
        </p>
      </main>
    );
  }

  const a = proof.parsed;
  const payer = a.sample?.payer ?? a.signer;
  const fromCostSnap = writtenByCostSnap(proof);
  const sigOk = signatureOk(proof);
  const timeOk = payment?.blockTime ? Math.abs(Date.parse(payment.blockTime) - Date.parse(a.paid.time)) <= 1000 : false;
  const amountOk = payment?.amountOut !== null && payment?.amountOut !== undefined ? Math.abs(payment.amountOut - a.paid.amount) <= Math.max(1e-6, a.paid.amount * 1e-6) : false;
  const usesGeckoTerminal = /GeckoTerminal/i.test(a.rate.source);

  return (
    <main className={styles.page}>
      <div className={styles.stripe} aria-hidden />
      <header className={styles.header}>
        <span className={styles.brand}>CostSnap proof</span>
        <span className={styles.network}>{solanaNetwork() === "devnet" ? "Solana devnet" : "Solana mainnet"}</span>
      </header>

      {!fromCostSnap ? (
        <p className={styles.foreign} role="alert">
          CostSnap did not write this transaction. Its text follows CostSnap&apos;s format, but its rate and value were not
          prepared by CostSnap: do not rely on them.
        </p>
      ) : null}

      {a.sample ? (
        <p className={styles.sample}>
          SAMPLE: the receipt was made for the demo and the payment is a public one ({short(a.sample.payer, 4, 4)}), not the
          signer&apos;s. Everything else on this page is real and checked live.
        </p>
      ) : null}

      <section className={styles.slip}>
        <p className={styles.label}>Value of the payment in the receipt currency</p>
        <p className={`mono ${styles.hero}`}>
          {money(a.value.amount, a.value.currency)} {a.value.currency}
        </p>
        <p className={`mono ${styles.rate}`}>
          1 {a.paid.symbol} = {a.rate.fiat} {a.rate.currency} ({a.rate.usd} USD)
        </p>
        <p className={styles.step}>
          {stepLabel(a.rate.granularity)} at {utc(a.rate.at)} · {a.rate.source}
        </p>
        {a.fx ? (
          <p className={styles.muted}>
            USD to {a.fx.currency}: {a.fx.usdToFiat}, {a.fx.source} rate at {utc(a.fx.at)} (it changes a few times a day, not every
            minute).
          </p>
        ) : null}
        <p className={styles.attribution}>
          <a href="https://www.coingecko.com/en/api?utm_source=costsnap&utm_medium=referral">Data provided by CoinGecko</a>
          {usesGeckoTerminal ? (
            <>
              {" · "}
              <a href="https://www.geckoterminal.com/?utm_source=costsnap&utm_medium=referral">On-chain data provided by GeckoTerminal</a>
            </>
          ) : null}
        </p>

        <hr className={styles.tear} />

        <dl className={styles.rows}>
          <dt>Receipt total</dt>
          <dd className="mono">
            {money(a.receiptTotal.amount, a.receiptTotal.currency)} {a.receiptTotal.currency}
          </dd>
          <dt>Receipt time</dt>
          <dd className="mono">
            {a.receiptTime.date} {a.receiptTime.time ?? "(no time printed)"} {a.receiptTime.timeZone}
          </dd>
          <dt>Gap</dt>
          <dd className="mono">
            {money(a.receiptTotal.amount - a.value.amount, a.value.currency)} {a.value.currency}
          </dd>
          <dt>Payment</dt>
          <dd className="mono">
            {a.paid.amount} {a.paid.symbol} at {utc(a.paid.time)} · <a href={mainnetTx(a.payment)}>{short(a.payment)}</a>
          </dd>
          <dt>Signed by</dt>
          <dd className="mono">
            <a href={explorer("address", a.signer)}>{short(a.signer)}</a>
          </dd>
          <dt>Receipt SHA-256</dt>
          <dd className={`mono ${styles.hash}`}>{a.receiptHash}</dd>
          <dt>Written</dt>
          <dd className="mono">
            {proof.blockTime ? utc(proof.blockTime) : "pending"} · <a href={explorer("tx", sig)}>{short(sig)}</a>
          </dd>
        </dl>
      </section>

      <section className={styles.checks} aria-label="Checks">
        <h2 className={styles.h2}>Checked on Solana at {utc(checks.checkedAt)}</h2>
        <ul>
          <Check ok={fromCostSnap}>
            Written by CostSnap{proof.feePayer ? ` (fee paid by ${short(proof.feePayer, 4, 4)})` : ""}, which prepared this text and its rate.
          </Check>
          <Check ok={sigOk}>
            The wallet {short(a.signer, 4, 4)} signed exactly this text; Solana checked the signature before recording it.
          </Check>
          {seeker ? (
            <Check ok>
              Signed from a Seeker: the signing wallet holds Seeker Genesis Token #{seeker.member}.
            </Check>
          ) : null}
          <Check ok={Boolean(payment?.found && payment.succeeded)}>The payment exists on Solana and succeeded.</Check>
          <Check ok={Boolean(payment?.payerSigned)}>
            The payment was signed by {a.sample ? "the public payer" : "the same wallet"} ({short(payer, 4, 4)}).
          </Check>
          <Check ok={timeOk}>The payment time matches the proof.</Check>
          <Check ok={amountOk}>
            {a.paid.amount} {a.paid.symbol} left the payer in that transaction.
          </Check>
        </ul>
      </section>

      <section className={styles.checks}>
        <h2 className={styles.h2}>Check the receipt file</h2>
        <HashCheck expected={a.receiptHash} sampleFile={a.receiptHash === SAMPLE.receiptHash ? "/sample-receipt.png" : null} />
      </section>

      <section className={styles.limits}>
        <h2 className={styles.h2}>What this proves, and what it does not</h2>
        <p>
          It proves that the holder of the wallet stated, at the time written, that a receipt with this SHA-256 was paid by this
          Solana payment, valued with CoinGecko market data at the price step shown above. It does not prove that the receipt itself is
          genuine, or who received the money. The receipt photo is never stored; only its hash is on chain.
        </p>
      </section>
    </main>
  );
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className={ok ? styles.ok : styles.bad}>
      <span aria-hidden>{ok ? "✓" : "✗"}</span> <span className={styles.visuallyHidden}>{ok ? "Passed:" : "Not confirmed:"}</span>{" "}
      {children}
    </li>
  );
}
