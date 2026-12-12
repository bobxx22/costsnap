import type { Metadata } from "next";
import styles from "../legal.module.css";

export const metadata: Metadata = { title: "CostSnap terms" };

export default function Terms() {
  return (
    <main className={styles.page}>
      <h1>Terms of use</h1>
      <p className={styles.muted}>CostSnap for Android and this website. Last updated 12 December 2026.</p>
      <ul>
        <li>CostSnap helps you keep records of what a crypto payment was worth. It is not tax, legal or financial advice.</li>
        <li>
          Prices come from CoinGecko data at the step the app shows (1-minute, 5-minute, hourly or daily). CoinGecko may
          revise recent values; a proof keeps the values used when it was written.
        </li>
        <li>
          A proof records your own statement, signed by your wallet. It does not certify that a receipt is genuine or who
          received the money. Only sign proofs for receipts and payments that are yours.
        </li>
        <li>Proofs are public and permanent on Solana.</li>
        <li>The service is provided as is, without warranty, and may be limited or stopped at any time.</li>
        <li>The app never asks your wallet to send a transaction; we pay the network fee for proofs.</li>
      </ul>
    </main>
  );
}
