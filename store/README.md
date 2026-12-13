# Solana dApp Store listing

Everything a listing needs that can be prepared without the publisher's accounts.

| Field | Value |
| --- | --- |
| App name (≤ 25) | CostSnap |
| Short description (≤ 50) | Tie a receipt to its Solana payment, signed |
| Package | `app.costsnap.mobile` |
| Category | Finance |
| Website | https://costsnap-proof.vercel.app |
| Privacy policy | https://costsnap-proof.vercel.app/privacy |
| Terms | https://costsnap-proof.vercel.app/terms |
| Icon | `icon-512.png` (512 × 512, no transparency) |
| Banner | `banner-1200x600.png` |
| Screenshots | `screenshots/` (emulator, 1080 × 2424) |

**Long description.** You paid for the team dinner, the hotel or the hardware in USDC or SOL and have to report it in
the currency on the receipt. CostSnap reads the paper receipt, finds the exact Solana payment from your wallet, prices
it at the market rate nearest the payment with CoinGecko data and shows the data step next to the rate. Your wallet
signs a short statement; CostSnap writes it to Solana and pays the fee, so you get a link anyone can open to check the
receipt, the payment and the rate. The statement is public: your wallet, the totals, the payment, the rate and the
receipt's SHA-256, never the photo. CostSnap keeps the receipt file privately as the proof's evidence, sends proofs to
Telegram or email, exports them all with their files, and offers an optional passport or ID check.

**Release APK.** `npm run apk` in `mobile/` signs with the release key when `~/.config/costsnap/keystore.properties`
exists (it is kept outside the repository). Certificate SHA-256:
`93:02:2F:82:FB:5E:F0:6E:3F:2F:2D:7D:25:D8:D8:30:D4:B8:19:B8:80:E9:7D:11:65:A8:B9:E0:9E:CE:89:C3`.

**Steps that need the publisher's own accounts** (not done): create the publisher account in the Solana Mobile
publisher portal and pass KYC, connect a publisher wallet with about 0.02 SOL, create the app and mint its App NFT,
upload the APK and these assets, then wait for review (several business days).
