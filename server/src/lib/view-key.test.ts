import { afterEach, describe, expect, it, vi } from "vitest";
import { signatureOf } from "@/test/proofs";
import { viewKey, viewKeyMatches, viewLink } from "./view-key";

const SECRET = "made-up-sponsor-secret";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("view keys", () => {
  it("are 22 base64url characters, fixed for a proof, different for each proof and each secret", () => {
    const key = viewKey(signatureOf(1), SECRET);
    expect(key).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(viewKey(signatureOf(1), SECRET)).toBe(key);
    expect(viewKey(signatureOf(2), SECRET)).not.toBe(key);
    expect(viewKey(signatureOf(1), "another-made-up-secret")).not.toBe(key);
  });

  it("open only their own proof", () => {
    const key = viewKey(signatureOf(1), SECRET);
    expect(viewKeyMatches(signatureOf(1), key, SECRET)).toBe(true);
    expect(viewKeyMatches(signatureOf(2), key, SECRET)).toBe(false);
    expect(viewKeyMatches(signatureOf(1), key, "another-made-up-secret")).toBe(false);
    expect(viewKeyMatches(signatureOf(1), `${key.slice(0, 21)}${key[21] === "A" ? "B" : "A"}`, SECRET)).toBe(false);
    for (const wrong of [null, undefined, "", key.slice(0, 21), `${key}A`, "../../etc/passwd/xxxxxx"]) {
      expect(viewKeyMatches(signatureOf(1), wrong, SECRET)).toBe(false);
    }
  });

  it("are not a sign-in session or an attestation seal: each purpose has its own key", async () => {
    const { createSession } = await import("./session");
    const { sealText } = await import("./attestation");
    const key = viewKey(signatureOf(1), SECRET);
    expect(createSession("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", SECRET).session).not.toContain(key);
    expect(sealText(signatureOf(1), SECRET).slice(0, 22)).not.toBe(key);
  });

  it("make the proof's private link, or the plain page without a secret", () => {
    vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
    vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
    expect(viewLink(signatureOf(1))).toBe(`https://proofs.example/p/${signatureOf(1)}?k=${viewKey(signatureOf(1), SECRET)}`);
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "");
    expect(viewLink(signatureOf(1))).toBe(`https://proofs.example/p/${signatureOf(1)}`);
  });
});
