import { getSeekerGenesisTokens } from "@solana-mobile/skr-genesis-token";
import { address, createSolanaRpc } from "@solana/kit";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { readAttestation, sponsorAddresses, type ReadAttestation } from "@/lib/attestation-tx";
import { env, historyRpcUrl, solanaNetwork, solanaRpcUrl } from "@/lib/env";
import { checkPayment, type PaymentCheck } from "@/lib/payment-check";
import { HashCheck } from "./hash-check";
import styles from "./proof.module.css";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CostSnap proof",
  description: "A receipt tied to its Solana payment at the market rate of that minute, signed by the payer.",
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
  return `https://explorer.solana.com/tx/${id}`;
}

function explorer(kind: "tx" | "address", id: string) {
  return `https://explorer.solana.com/${kind}/${id}${solanaNetwork() === "devnet" ? "?cluster=devnet" : ""}`;
}

function short(value: string, head = 6, tail = 6) {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

function money(value: number) {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

function stepLabel(g: string) {
  return g === "1m" ? "1-minute price" : g === "5m" ? "5-minute price" : g === "hourly" ? "Hourly price" : "Daily price";
}

function utc(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export default async function ProofPage({ params }: { params: Promise<{ sig: string }> }) {
  const { sig } = await params;
  if (!SIGNATURE.test(sig)) notFound();

  let proof: ReadAttestation;
  try {
    proof = await readAttestation(rpc(), sig);
  } catch {
    return (
      <main className={styles.page}>
        <h1 className={styles.title}>CostSnap proof</h1>
        <p className={styles.bad}>Solana could not be reached. Reload the page in a minute.</p>
      </main>
    );
  }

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
  let payment: PaymentCheck | null = null;
  try {
    payment = await checkPayment(createSolanaRpc(historyRpcUrl()), a.payment, payer, a.paid.symbol);
  } catch {
    payment = null;
  }

  const sponsors = sponsorAddresses(env("SOLANA_SPONSOR_SECRET"), env("SPONSOR_ADDRESSES"));
  const writtenByCostSnap = proof.feePayer !== null && sponsors.includes(proof.feePayer);
  const sigOk = proof.signatureValid && proof.consistent && !proof.failed;

  // The signature above proves control of the wallet; if that wallet holds a Seeker Genesis Token, the proof was
  // signed by the owner of a Seeker phone. Informational: no token is not a failure.
  let seeker: { member: string } | null = null;
  if (writtenByCostSnap && sigOk) {
    try {
      const tokens = await getSeekerGenesisTokens(createSolanaRpc(historyRpcUrl()), address(a.signer), {
        abortSignal: AbortSignal.timeout(6000),
      });
      if (tokens[0]) seeker = { member: tokens[0].memberNumber.toString() };
    } catch {
      seeker = null;
    }
  }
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

      {!writtenByCostSnap ? (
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
          {money(a.value.amount)} {a.value.currency}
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
            {money(a.receiptTotal.amount)} {a.receiptTotal.currency}
          </dd>
          <dt>Receipt time</dt>
          <dd className="mono">
            {a.receiptTime.date} {a.receiptTime.time ?? "(no time printed)"} {a.receiptTime.timeZone}
          </dd>
          <dt>Gap</dt>
          <dd className="mono">
            {money(a.receiptTotal.amount - a.value.amount)} {a.value.currency}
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
        <h2 className={styles.h2}>Checked just now</h2>
        <ul>
          <Check ok={writtenByCostSnap}>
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
        <HashCheck expected={a.receiptHash} sampleFile={a.sample ? "/sample-receipt.png" : null} />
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
