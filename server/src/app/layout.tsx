import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CostSnap: snap the receipt, lock the rate, prove the spend",
  description:
    "CostSnap ties a paper receipt to the exact Solana payment, prices it at the market rate of that minute with CoinGecko data, and writes a proof the payer signed.",
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
