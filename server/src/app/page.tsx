import styles from "./home.module.css";

const REPO = "https://github.com/bobxx22/costsnap";

export default function Home() {
  return (
    <main className={styles.page}>
      <div className={styles.stripe} aria-hidden />
      <header className={styles.header}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.png" alt="" width={40} height={40} className={styles.icon} />
        <span className={styles.brand}>CostSnap</span>
      </header>

      <h1 className={styles.title}>
        Snap the receipt.
        <br />
        Lock the rate.
        <br />
        Prove the spend.
      </h1>
      <p className={styles.lead}>
        You paid for the team dinner in USDC or SOL and have to report it in the currency on the receipt. CostSnap ties
        the paper receipt to the exact Solana payment, prices it at the market rate nearest the payment with CoinGecko
        data (1-minute where the data has it, otherwise 5-minute or hourly, always labelled), and lets you sign a proof
        anyone can check from a link.
      </p>

      <ol className={styles.steps}>
        <li>
          <b>Snap</b> the receipt, or share a photo or PDF to the app.
        </li>
        <li>
          <b>Check</b> the date, time, total and currency it read.
        </li>
        <li>
          <b>Match</b>: your wallet&apos;s payment around that time, valued at the rate nearest it, with its real data step.
        </li>
        <li>
          <b>Sign</b>: your wallet signs a short statement; the proof is written to Solana mainnet, the fee is on us.
        </li>
      </ol>

      <div className={styles.actions}>
        <a className={styles.primary} href={`${REPO}/releases/latest`}>
          Get the Android app
        </a>
        <a className={styles.secondary} href={REPO}>
          Source code
        </a>
      </div>

      <p className={styles.note}>
        No payment of your own yet? In the app, choose &quot;Try with a sample receipt&quot;: a made-up receipt (marked
        SAMPLE) tied to a real public payment, priced live. Your wallet only signs a message, so an empty wallet works.
      </p>

      <footer className={styles.footer}>
        <a href="https://www.coingecko.com/en/api?utm_source=costsnap&utm_medium=referral">Data provided by CoinGecko</a>
        {" · "}
        <a href="https://www.geckoterminal.com/?utm_source=costsnap&utm_medium=referral">
          On-chain data provided by GeckoTerminal
        </a>
      </footer>
    </main>
  );
}
