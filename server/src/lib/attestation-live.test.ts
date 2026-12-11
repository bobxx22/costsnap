import { createSolanaRpc, generateKeyPairSigner, lamports, signBytes } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { attestationText } from "./attestation";
import { AttestationSendError, MEMO_V2, MEMO_V4, readAttestation, writeAttestation } from "./attestation-tx";

/**
 * Writes real proofs to a local validator and reads them back. Off by default; run with
 *   LOCAL_RPC=http://127.0.0.1:8899 npx vitest run src/lib/attestation-live.test.ts
 * against `solana-mobile localnet start --engine surfpool --network mainnet` (a local fork of mainnet,
 * so the memo programs and the Ed25519 precompile are the real ones).
 */
const LOCAL_RPC = process.env.LOCAL_RPC;

describe.skipIf(!LOCAL_RPC)("attestation on a local validator", () => {
  const rpc = createSolanaRpc(LOCAL_RPC ?? "http://127.0.0.1:8899");

  async function funded() {
    const sponsor = await generateKeyPairSigner();
    await rpc.requestAirdrop(sponsor.address, lamports(1_000_000_000n)).send();
    for (let i = 0; i < 30; i++) {
      const { value } = await rpc.getBalance(sponsor.address).send();
      if (value > 0n) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    return sponsor;
  }

  function text(signer: string, sample = false) {
    return attestationText({
      signer,
      receiptHash: "7c134f1df8dde014c26d92dfc810d074e27316690e1a57038e57aa08b882b1a8",
      receipt: { amount: 2215, currency: "UAH", date: "2026-12-10", time: "21:53", timeZone: "Europe/Kyiv" },
      payment: {
        signature: "giuRVEBVdx5RbaYSdRaShWoqSMiCmHbfQs3b8QpUQ5op8R4FSh2v1eTWt7KpWv7CuDpQYx2WzxwYxAoQ8hCrKXQ",
        payer: sample ? "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS" : signer,
        amount: 49.02,
        symbol: "USDC",
        time: "2026-12-10T19:55:45Z",
      },
      rate: { fiat: 45.18646, currency: "UAH", usd: 0.99969, granularity: "hourly", at: "2026-12-10T20:00:00Z", source: "CoinGecko hourly price" },
      fx: { usdToFiat: 45.2, at: "2026-12-10T20:00:00Z", source: "CoinGecko" },
      value: 2215.0,
      sample,
      issuedAt: new Date().toISOString(),
    });
  }

  for (const [name, program] of [
    ["memo v4", MEMO_V4],
    ["memo v2", MEMO_V2],
  ] as const) {
    it(`writes a sample proof with ${name} and reads it back, verified`, async () => {
      const sponsor = await funded();
      const wallet = await generateKeyPairSigner(); // empty wallet, never funded
      const message = text(wallet.address, true);
      const signature = await signBytes(wallet.keyPair.privateKey, new TextEncoder().encode(message));
      const tx = await writeAttestation({ rpc, sponsor, text: message, signer: wallet.address, signature, memoProgram: program });
      const back = await readAttestation(rpc, tx);
      expect(back.found).toBe(true);
      expect(back.failed).toBe(false);
      expect(back.text).toBe(message);
      expect(back.ed25519Signer).toBe(wallet.address);
      expect(back.signatureValid).toBe(true);
      expect(back.consistent).toBe(true);
      expect(back.parsed?.sample?.payer).toBe("H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS");
      expect(back.feePayer).toBe(sponsor.address);
      const { value: balance } = await rpc.getBalance(wallet.address).send();
      expect(balance).toBe(0n);
    }, 90_000);
  }

  it("refuses a text the wallet did not sign", async () => {
    const sponsor = await funded();
    const wallet = await generateKeyPairSigner();
    const message = text(wallet.address);
    const signature = await signBytes(wallet.keyPair.privateKey, new TextEncoder().encode(message));
    await expect(
      writeAttestation({ rpc, sponsor, text: message.replace("2215.00 UAH", "2915.00 UAH"), signer: wallet.address, signature }),
    ).rejects.toBeInstanceOf(AttestationSendError);
  }, 90_000);
});
