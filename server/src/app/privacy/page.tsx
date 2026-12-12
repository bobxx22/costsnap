import type { Metadata } from "next";
import styles from "../legal.module.css";

export const metadata: Metadata = { title: "CostSnap privacy" };

export default function Privacy() {
  return (
    <main className={styles.page}>
      <h1>Privacy</h1>
      <p className={styles.muted}>CostSnap for Android and this website. Last updated 12 December 2026.</p>

      <h2>What stays on your phone</h2>
      <p>
        The photo or PDF of the receipt in hand (an earlier receipt&apos;s file, and the copies the camera, the file
        picker and photo resizing leave in the app&apos;s cache, are deleted when you start the next one), a list of the
        proofs you signed, and a random install id. They are left out of Android cloud backups and of transfers to a new
        phone. Deleting the app deletes them.
      </p>

      <h2>What reaches our server, and for how long</h2>
      <ul>
        <li>
          <b>Reading a receipt:</b> a downscaled copy of the photo (or the PDF) is sent once to our server and passed to the
          Anthropic API (model claude-haiku-5-5) to read the date, time, total, currency and merchant; a PDF&apos;s length is
          counted there first, so a PDF passes twice. The server does not store the file
          or write it to logs. Buyer names and card numbers are not extracted.
        </li>
        <li>
          <b>Finding the payment:</b> your public wallet address and the fields you confirmed are used to look up the
          wallet&apos;s public Solana payments through CoinGecko and Helius. They are not stored.
        </li>
        <li>
          <b>Limits:</b> to stop abuse we count requests per install id, per IP network and per wallet. Only salted hashes
          of these are stored, for at most 30 days.
        </li>
      </ul>

      <h2>What is public by design</h2>
      <p>
        A proof is a Solana transaction that anyone can read. It contains your wallet address, the SHA-256 of the receipt
        file, the payment, the amounts, the rate and the receipt&apos;s date, time, time zone and currency. It does not
        contain the photo or the merchant name. Proofs on Solana cannot be deleted; do not sign one for a receipt you want
        to keep private.
      </p>

      <h2>No accounts, no tracking</h2>
      <p>There are no user accounts, no analytics and no advertising.</p>

      <h2>Contact</h2>
      <p>
        Questions: open an issue at <a href="https://github.com/bobxx22/costsnap/issues">github.com/bobxx22/costsnap</a>.
      </p>
    </main>
  );
}
