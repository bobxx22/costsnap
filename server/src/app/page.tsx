export default function Home() {
  return (
    <main style={{ maxWidth: 640, margin: "0 auto", padding: "48px 16px" }}>
      <h1 style={{ fontSize: 28, letterSpacing: -0.8, margin: 0 }}>CostSnap</h1>
      <p style={{ color: "var(--text-secondary)", lineHeight: 1.5 }}>
        Snap the receipt. Lock the rate. Prove the spend. An Android app that ties a paper receipt to the exact Solana
        payment, prices it at the market rate of that minute with CoinGecko data, and writes a proof the payer signed.
      </p>
    </main>
  );
}
