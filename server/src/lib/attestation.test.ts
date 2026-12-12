import { generateKeyPairSigner, signBytes } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  attestationText,
  fiatDecimals,
  formatFiat,
  formatPrice,
  formatToken,
  parseAttestationText,
  sealMatches,
  sealText,
  type AttestationFields,
} from "./attestation";
import { buildAttestationTransaction, ed25519Instruction, verifyWalletSignature } from "./attestation-tx";

const base: AttestationFields = {
  signer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  receiptHash: "9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7",
  receipt: { amount: 1840, currency: "uah", date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv" },
  payment: {
    signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
    payer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    amount: 44.37,
    symbol: "USDC",
    time: "2026-12-10T19:17:42.000Z",
  },
  rate: { fiat: 41.49, currency: "UAH", usd: 0.9998, granularity: "5m", at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  fx: { usdToFiat: 41.4983, at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  value: 1840.9137,
  sample: false,
  issuedAt: "2026-12-12T01:30:00.123Z",
};

describe("attestation text", () => {
  it("is readable, stable and round-trips", () => {
    const text = attestationText(base);
    expect(text).toBe(
      [
        "CostSnap proof v1",
        "signer: 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        "receipt sha256: 9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7",
        "receipt total: 1840.00 UAH on 2026-12-10 21:14 Europe/Kyiv",
        "payment: 5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
        "paid: 44.37 USDC at 2026-12-10T19:17:42Z",
        "rate: 1 USDC = 41.49 UAH = 0.9998 USD, 5m price at 2026-12-10T19:15:00Z, CoinGecko",
        "fx: 1 USD = 41.4983 UAH, CoinGecko at 2026-12-10T19:15:00Z",
        "value: 1840.91 UAH",
        "issued: 2026-12-12T01:30:00Z",
      ].join("\n"),
    );
    const parsed = parseAttestationText(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.signer).toBe(base.signer);
    expect(parsed!.receiptTotal).toEqual({ amount: 1840, currency: "UAH" });
    expect(parsed!.receiptTime).toEqual({ date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv" });
    expect(parsed!.paid).toEqual({ amount: 44.37, symbol: "USDC", time: "2026-12-10T19:17:42Z" });
    expect(parsed!.rate).toMatchObject({ fiat: 41.49, currency: "UAH", usd: 0.9998, granularity: "5m", source: "CoinGecko" });
    expect(parsed!.fx).toMatchObject({ usdToFiat: 41.4983, currency: "UAH" });
    expect(parsed!.value).toEqual({ amount: 1840.91, currency: "UAH" });
    expect(parsed!.sample).toBeNull();
    expect(new TextEncoder().encode(text).length).toBeLessThan(560);
  });

  it("marks the sample and a receipt without a printed time", () => {
    const text = attestationText({
      ...base,
      sample: true,
      payment: { ...base.payment, payer: "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS" },
      receipt: { ...base.receipt, time: null, currency: "USD" },
      fx: null,
    });
    expect(text).toContain("sample: demo receipt; public payment by H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS, not by the signer");
    expect(text).not.toContain("fx:");
    const parsed = parseAttestationText(text)!;
    expect(parsed.sample).toEqual({ payer: "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS" });
    expect(parsed.receiptTime.time).toBeNull();
    expect(parsed.fx).toBeNull();
    expect(new TextEncoder().encode(text).length).toBeLessThan(640);
  });

  it("refuses texts that are not ours", () => {
    expect(parseAttestationText("gm")).toBeNull();
    expect(parseAttestationText(attestationText(base).replace("receipt sha256: 9f", "receipt sha256: zz"))).toBeNull();
  });

  it("formats numbers without float noise", () => {
    expect(formatToken(0.1 + 0.2)).toBe("0.3");
    expect(formatToken(1e-9)).toBe("0.000000001");
    expect(formatToken(12)).toBe("12");
    expect(formatPrice(2575.913)).toBe("2575.91");
    expect(formatPrice(0.99974)).toBe("0.99974");
    expect(formatPrice(45.200013)).toBe("45.2");
  });
});

describe("seal", () => {
  it("accepts only the text it sealed, with the same secret", () => {
    const text = attestationText(base);
    const token = sealText(text, "secret-a");
    expect(sealMatches(text, token, "secret-a")).toBe(true);
    expect(sealMatches(text, token, "secret-b")).toBe(false);
    expect(sealMatches(text.replace("1840.91", "1940.91"), token, "secret-a")).toBe(false);
    expect(sealMatches(text, `${token}x`, "secret-a")).toBe(false);
  });
});

describe("money in the receipt currency", () => {
  it("has two decimals, or three where the currency prints three", () => {
    expect(fiatDecimals("UAH")).toBe(2);
    expect(fiatDecimals("usd")).toBe(2);
    expect(fiatDecimals("KWD")).toBe(3);
    expect(fiatDecimals("BHD")).toBe(3);
    // No minor units still reads as before: 2215.00, not 2215.
    expect(fiatDecimals("JPY")).toBe(2);
    expect(fiatDecimals("XYZ")).toBe(2);
    expect(formatFiat(12.345, "KWD")).toBe("12.345");
    expect(formatFiat(2215, "UAH")).toBe("2215.00");
  });

  it("reads back a three-decimal total and value", () => {
    const kwd = attestationText({ ...base, receipt: { ...base.receipt, amount: 12.345, currency: "kwd" }, value: 12.344, fx: null });
    expect(kwd).toContain("receipt total: 12.345 KWD");
    expect(parseAttestationText(kwd)).toMatchObject({ receiptTotal: { amount: 12.345, currency: "KWD" }, value: { amount: 12.344 } });
    // Older two-decimal texts still read.
    expect(parseAttestationText(attestationText(base))).not.toBeNull();
  });
});

describe("attestation text hardening", () => {
  it("refuses fields that would add a line or are not base58", () => {
    expect(() => attestationText({ ...base, receipt: { ...base.receipt, timeZone: "Europe/Kyiv\npayment: X" } })).toThrow(/line break/);
    expect(() => attestationText({ ...base, rate: { ...base.rate, source: "CoinGecko\r\nvalue: 1.00 UAH" } })).toThrow(/line break/);
    expect(() => attestationText({ ...base, payment: { ...base.payment, signature: "../address/x" } })).toThrow(/base58/);
    expect(() => attestationText({ ...base, signer: "not a wallet" })).toThrow(/base58/);
  });

  it("does not read a text that names a key twice or has odd wallets", () => {
    const text = attestationText(base);
    expect(parseAttestationText(`${text}\nvalue: 9999.00 UAH`)).toBeNull();
    expect(parseAttestationText(text.replace(`signer: ${base.signer}`, "signer: ../tx/evil"))).toBeNull();
    expect(parseAttestationText(text.replace(`payment: ${base.payment.signature}`, "payment: abc?cluster=devnet"))).toBeNull();
    const payer = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
    const sample = attestationText({ ...base, sample: true, payment: { ...base.payment, payer } });
    expect(parseAttestationText(sample)).not.toBeNull();
    expect(parseAttestationText(sample.replace(`public payment by ${payer}`, "public payment by ../x"))).toBeNull();
  });
});

describe("wallet signature", () => {
  it("verifies the wallet's ed25519 signature over the exact bytes", async () => {
    const wallet = await generateKeyPairSigner();
    const text = attestationText({ ...base, signer: wallet.address });
    const bytes = new TextEncoder().encode(text);
    const signature = await signBytes(wallet.keyPair.privateKey, bytes);
    expect(await verifyWalletSignature(wallet.address, bytes, signature)).toBe(true);
    expect(await verifyWalletSignature(wallet.address, new TextEncoder().encode(`${text} `), signature)).toBe(false);
    expect(await verifyWalletSignature(base.signer, bytes, signature)).toBe(false);
    expect(await verifyWalletSignature(wallet.address, bytes, signature.slice(0, 63))).toBe(false);
  });

  it("builds a transaction under the size limit with the precompile pointing at the memo", async () => {
    const wallet = await generateKeyPairSigner();
    const sponsor = await generateKeyPairSigner();
    const text = attestationText({ ...base, signer: wallet.address, sample: true });
    const signature = await signBytes(wallet.keyPair.privateKey, new TextEncoder().encode(text));
    const ix = ed25519Instruction({ signer: wallet.address, signature, ownIndex: 2, messageIndex: 3, messageLength: 10 });
    const view = new DataView((ix.data as Uint8Array).buffer);
    expect(view.getUint16(14, true)).toBe(3);
    expect(ix.accounts?.[0]?.address).toBe(wallet.address);
    const tx = await buildAttestationTransaction({
      sponsor,
      text,
      signer: wallet.address,
      signature,
      latestBlockhash: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n },
    });
    expect(tx.messageBytes.length + 1 + 64).toBeLessThanOrEqual(1232);
  });
});

describe("sponsor addresses", () => {
  it("derives the sponsor from its secret and keeps earlier ones", async () => {
    const { sponsorAddresses } = await import("./attestation-tx");
    const { getAddressDecoder } = await import("@solana/kit");
    const secret = Array.from({ length: 64 }, (_, i) => i);
    const expected = getAddressDecoder().decode(Uint8Array.from(secret.slice(32)));
    expect(sponsorAddresses(JSON.stringify(secret), undefined)).toEqual([expected]);
    expect(sponsorAddresses(undefined, " A1, B2 ,")).toEqual(["A1", "B2"]);
    expect(sponsorAddresses("not a key", "A1")).toEqual(["A1"]);
  });
});
