import type { Metadata } from "next";
import styles from "../legal.module.css";

export const metadata: Metadata = { title: "CostSnap terms" };

export default function Terms() {
  return (
    <main className={styles.page}>
      <h1>Terms of use</h1>
      <p className={styles.muted}>CostSnap for Android and this website. Last updated 14 December 2026.</p>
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
        <li>
          CostSnap keeps the receipt file of each proof as its evidence while a proof of the last five years names it, and
          shows it only with the proofs of a wallet it was uploaded for (see <a href="/privacy">Privacy</a>). It is not
          deleted on request before then, because the proof depends on it. A file no proof names is deleted after 7 days.
        </li>
        <li>
          The passport or ID check is optional and is done by Didit. Check only with your own document. Checking for someone
          else, or letting someone else check for you, is forbidden and ends your use of CostSnap. A passed check is not a
          guarantee about a person or a receipt.
        </li>
        <li>
          If you link Telegram, the CostSnap bot sends that chat each new proof (while that setting is on), your latest proof
          when you ask with /last, and your proofs with their receipt files as a ZIP when you ask with /export. Its proof links
          show the receipt file to whoever holds them. Unlink at any time in Settings or with /unlink.
        </li>
        <li>The app never asks your wallet to send a transaction; we pay the network fee for proofs.</li>
        <li>The service is provided as is, without warranty, and may be limited or stopped at any time.</li>
      </ul>
    </main>
  );
}
