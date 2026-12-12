import { generateKeyPairSigner, type Address } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import {
  AttestationSendError,
  memoText,
  paidBySponsor,
  settlePendingProof,
  sponsorProofCandidates,
  writeAttestation,
} from "./attestation-tx";

type Rpc = Parameters<typeof writeAttestation>[0]["rpc"];

/** A stand-in for the RPC client: each method returns { send } with the given answer. */
function fakeRpc(methods: Record<string, (...args: unknown[]) => unknown>): Rpc {
  const rpc: Record<string, unknown> = {};
  for (const [name, answer] of Object.entries(methods)) {
    rpc[name] = vi.fn((...args: unknown[]) => ({ send: async () => answer(...args) }));
  }
  return rpc as unknown as Rpc;
}

const SPONSOR = "Brj77Qt5XAznN6sTAtL9fBNmNyx6uCQYFTqMxtyh1mG1" as Address;
const OTHER = "6v8Wy9TEhfZXzdXVspXYs7bh42N7B7z9jALkz83yxKoC";
const PROOF = "CostSnap proof v1\nsigner: x";

describe("memoText", () => {
  it("reads the one memo of a transaction", () => {
    expect(memoText(`[${PROOF.length}] ${PROOF}`)).toBe(PROOF);
    // The length is in bytes, not characters.
    expect(memoText("[4] ПП")).toBe("ПП");
  });

  it("gives nothing for no memo, several memos or a wrong length", () => {
    expect(memoText(null)).toBeNull();
    expect(memoText("")).toBeNull();
    expect(memoText("[5] hello; [3] abc")).toBeNull();
    expect(memoText("[6] hello")).toBeNull();
    expect(memoText("hello")).toBeNull();
  });
});

describe("sponsorProofCandidates", () => {
  it("keeps successful transactions since the time whose memo is in the proof format", async () => {
    const memo = `[${PROOF.length}] ${PROOF}`;
    const rpc = fakeRpc({
      getSignaturesForAddress: () => [
        { signature: "new", blockTime: 2000n, err: null, memo },
        { signature: "unknown-time", blockTime: null, err: null, memo },
        { signature: "failed", blockTime: 2000n, err: { InstructionError: [0, "Custom"] }, memo },
        { signature: "transfer", blockTime: 2000n, err: null, memo: null },
        { signature: "other-memo", blockTime: 2000n, err: null, memo: "[5] hello" },
        { signature: "old", blockTime: 999n, err: null, memo },
      ],
    });
    const list = await sponsorProofCandidates(rpc, SPONSOR, 1000, 5000);
    expect(list.map((c) => c.signature)).toEqual(["new", "unknown-time"]);
    expect(list[0]).toEqual({ signature: "new", blockTimeSec: 2000, text: PROOF });
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledWith(SPONSOR, expect.objectContaining({ limit: 1000 }));
  });
});

describe("paidBySponsor", () => {
  const tx = (payer: string, err: unknown = null) => ({ meta: { err }, transaction: { message: { accountKeys: [payer, OTHER] } } });

  it("is true only when the sponsor paid and the transaction succeeded", async () => {
    expect(await paidBySponsor(fakeRpc({ getTransaction: () => tx(SPONSOR) }), "sig-paid", SPONSOR)).toBe(true);
    expect(await paidBySponsor(fakeRpc({ getTransaction: () => tx(OTHER) }), "sig-other", SPONSOR)).toBe(false);
    expect(await paidBySponsor(fakeRpc({ getTransaction: () => tx(SPONSOR, "fail") }), "sig-failed", SPONSOR)).toBe(false);
  });

  it("reads a transaction once, but asks again for one not found yet", async () => {
    const found = fakeRpc({ getTransaction: () => tx(SPONSOR) });
    await paidBySponsor(found, "sig-once", SPONSOR);
    await paidBySponsor(found, "sig-once", SPONSOR);
    expect(found.getTransaction).toHaveBeenCalledTimes(1);

    const missing = fakeRpc({ getTransaction: () => null });
    expect(await paidBySponsor(missing, "sig-later", SPONSOR)).toBe(false);
    expect(await paidBySponsor(missing, "sig-later", SPONSOR)).toBe(false);
    expect(missing.getTransaction).toHaveBeenCalledTimes(2);
  });
});

describe("settlePendingProof", () => {
  const pending = { signature: "Pending1111", lastValidBlockHeight: 100n };
  const rpc = (status: unknown, height: bigint) =>
    fakeRpc({ getSignatureStatuses: () => ({ value: [status] }), getBlockHeight: () => height });

  it("returns the signature once it is confirmed", async () => {
    expect(await settlePendingProof(rpc({ err: null, confirmationStatus: "confirmed" }, 50n), pending)).toBe("Pending1111");
  });

  it("gives up on a transaction that failed or can no longer land", async () => {
    expect(await settlePendingProof(rpc({ err: "fail", confirmationStatus: "confirmed" }, 50n), pending)).toBeNull();
    expect(await settlePendingProof(rpc(null, 101n), pending)).toBeNull();
  });

  it("asks to wait while it may still land", async () => {
    const error = await settlePendingProof(rpc(null, 100n), pending).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AttestationSendError);
    expect(error).toMatchObject({ kind: "unconfirmed", pending });
  });
});

describe("writeAttestation", () => {
  async function write(rpcMethods: Record<string, (...args: unknown[]) => unknown>, timeoutMs: number) {
    const sponsor = await generateKeyPairSigner();
    const wallet = await generateKeyPairSigner();
    const rpc = fakeRpc({
      getLatestBlockhash: () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100n } }),
      ...rpcMethods,
    });
    return writeAttestation({ rpc, sponsor, text: PROOF, signer: wallet.address, signature: new Uint8Array(64), timeoutMs }).catch(
      (e: unknown) => e,
    );
  }

  it("tells an unfunded sponsor apart from other refusals", async () => {
    expect(await write({ simulateTransaction: () => ({ value: { err: "AccountNotFound" } }) }, 0)).toMatchObject({ kind: "unfunded" });
    expect(await write({ simulateTransaction: () => ({ value: { err: { InsufficientFundsForRent: { account_index: 0 } } } }) }, 0)).toMatchObject({
      kind: "unfunded",
    });
    expect(await write({ simulateTransaction: () => ({ value: { err: { InstructionError: [2, "Custom"] } } }) }, 0)).toMatchObject({
      kind: "refused",
    });
  });

  it("hands back the sent transaction when it stops waiting before the blockhash runs out", async () => {
    const error = await write({ simulateTransaction: () => ({ value: { err: null } }) }, 0);
    expect(error).toMatchObject({ kind: "unconfirmed", pending: { lastValidBlockHeight: 100n } });
    expect((error as AttestationSendError).pending?.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  });
});
