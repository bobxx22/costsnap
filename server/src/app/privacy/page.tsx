import type { Metadata } from "next";
import styles from "../legal.module.css";

export const metadata: Metadata = { title: "CostSnap privacy" };

export default function Privacy() {
  return (
    <main className={styles.page}>
      <h1>Privacy</h1>
      <p className={styles.muted}>CostSnap for Android and this website. Last updated 14 December 2026.</p>

      <h2>On your phone</h2>
      <p>
        The photo or PDF of the receipt in hand (an earlier receipt&apos;s file, and the copies the camera, the file picker
        and photo resizing leave in the app&apos;s cache, are deleted when you start the next one), the proofs you signed, a
        random install id, the session that keeps you signed in and the email address you set for sending proofs. They are left out of Android cloud backups and of transfers to
        a new phone. Deleting the app deletes them.
      </p>

      <h2>What CostSnap keeps, and why</h2>
      <p>
        A proof is only worth something if it can be looked into later, so CostSnap keeps a record of how each one was made:
      </p>
      <ul>
        <li>
          <b>The receipt file</b>, exactly as the phone sent it before you signed, including anything inside it, such as the
          time a photo was taken. It is the evidence the proof names by its SHA-256, so it cannot be swapped later. CostSnap
          also keeps which wallets it was uploaded for: only the proofs those wallets signed show it.
        </li>
        <li>
          <b>What was read</b> from the receipt, <b>what you changed</b>, <b>the payments offered</b> and <b>the proof you
          signed</b>.
        </li>
        <li>
          <b>Who asked:</b> your wallet address, salted hashes of the install id and of the IP network, the country the
          request came from, and the app version and phone model as the app reports them.
        </li>
        <li>
          <b>If you link Telegram:</b> the chat id and your @name, to send proofs there.
        </li>
        <li>
          <b>If you check your passport or ID:</b> the result, its date, whether it ran in test mode and Didit&apos;s session
          id. Never the document, your photo or your name.
        </li>
      </ul>
      <p>
        A downscaled copy of a photo, or the PDF as it is, is passed to the Anthropic API to read it (a PDF also once before,
        to count its length; a try that fails is repeated once). That copy is not kept. Buyer names and card numbers are not
        extracted. There are no analytics and no advertising.
      </p>

      <h2>Where</h2>
      <ul>
        <li>Supabase, in the EU (Frankfurt): the records and the receipt files, in private storage.</li>
        <li>Vercel: runs this server.</li>
        <li>The Anthropic API: reads receipts.</li>
        <li>CoinGecko and Helius: prices and your wallet&apos;s public Solana payments.</li>
        <li>Telegram: the proofs you have the bot send, when you link it.</li>
        <li>
          Didit: identity checks, if you start one. You give your document to Didit, under{" "}
          <a href="https://didit.me">Didit&apos;s own privacy policy</a>.
        </li>
      </ul>

      <h2>Who can see it</h2>
      <ul>
        <li>You, signed in to the app with your wallet: your proofs, and the receipt files uploaded for them.</li>
        <li>
          Whoever you give a private link: a proof link with a key, like the ones the Telegram bot sends, also shows the
          receipt file.
        </li>
        <li>
          Anyone with a proof&apos;s public link, without a key: what the proof holds on Solana, whether CostSnap holds its
          receipt file and since when (never the file itself), and, when the signing wallet passed a passport or ID check,
          that it did, on which date and whether in test mode. That check is shown on every public proof page of that
          wallet.
        </li>
        <li>CostSnap, when a proof is disputed or the law requires it.</li>
      </ul>

      <h2>For how long</h2>
      <p>A clean-up runs every day and deletes what is due, so each of these may last up to a day longer.</p>
      <ul>
        <li>Proofs and the activity log: five years, then deleted.</li>
        <li>
          A receipt file: while a proof of the last five years names it, then deleted (a proof CostSnap sent counts even when
          its confirmation never came back). A file no proof names, for example when you left before signing, is deleted 7
          days after it was uploaded; an upload that was never checked, after 3 hours.
        </li>
        <li>
          Limit counters: 30 days. Payment options prepared for signing: 30 days (the one you sign stays with its proof).
          Telegram link codes and sign-in codes: a day. Exports: the hour their link works.
        </li>
        <li>
          A proof on Solana stays there for good: it holds your wallet address, the receipt&apos;s SHA-256, the payment, the
          amounts, the rate and the receipt&apos;s date, time, time zone and currency (not the file or the merchant). Do not
          sign one for a receipt you want to keep private.
        </li>
      </ul>
      <p>
        A receipt file tied to a written proof is not deleted on request before then, because the proof depends on it. You
        can unlink Telegram at any time in Settings or with /unlink; its chat id is then deleted.
      </p>

      <h2>Contact</h2>
      <p>
        Questions: open an issue at <a href="https://github.com/bobxx22/costsnap/issues">github.com/bobxx22/costsnap</a>.
      </p>
    </main>
  );
}
