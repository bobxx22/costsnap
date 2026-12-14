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
    const list = await sponsorProofCandidates(rpc, SPONSOR, 1000);
    expect(list.map((c) => c.signature)).toEqual(["new", "unknown-time"]);
    expect(list[0]).toEqual({ signature: "new", blockTimeSec: 2000, text: PROOF });
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledWith(SPONSOR, expect.objectContaining({ limit: 1000 }));
    // The page reached back past the start time: no second page.
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledTimes(1);
  });

  it("reads further pages until it reaches the start time, so other transactions cannot hide the day's proofs", async () => {
    const memo = `[${PROOF.length}] ${PROOF}`;
    const pages = [
      [{ signature: "junk1", blockTime: 3000n, err: null, memo: null }, { signature: "junk2", blockTime: 2900n, err: null, memo: null }],
      [{ signature: "proof", blockTime: 2000n, err: null, memo }, { signature: "older", blockTime: 900n, err: null, memo }],
      [{ signature: "never", blockTime: 800n, err: null, memo }],
    ];
    let call = 0;
    const rpc = fakeRpc({ getSignaturesForAddress: () => pages[call++] ?? [] });
    const list = await sponsorProofCandidates(rpc, SPONSOR, 1000, { pageSize: 2 });
    expect(list.map((c) => c.signature)).toEqual(["proof"]);
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledTimes(2);
    expect(rpc.getSignaturesForAddress).toHaveBeenLastCalledWith(SPONSOR, expect.objectContaining({ before: "junk2", limit: 2 }));
    // And never more than maxPages.
    call = 0;
    const capped = fakeRpc({ getSignaturesForAddress: () => pages[0] });
    await sponsorProofCandidates(capped, SPONSOR, 1000, { pageSize: 2, maxPages: 3 });
    expect(capped.getSignaturesForAddress).toHaveBeenCalledTimes(3);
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

  it("tells an unfunded sponsor apart from other refusals, a missing program included", async () => {
    expect(await write({ simulateTransaction: () => ({ value: { err: "AccountNotFound" } }) }, 0)).toMatchObject({ kind: "unfunded" });
    expect(await write({ simulateTransaction: () => ({ value: { err: { InsufficientFundsForRent: { account_index: 0 } } } }) }, 0)).toMatchObject({
      kind: "unfunded",
    });
    expect(await write({ simulateTransaction: () => ({ value: { err: { InstructionError: [2, "Custom"] } } }) }, 0)).toMatchObject({
      kind: "refused",
    });
    expect(await write({ simulateTransaction: () => ({ value: { err: "ProgramAccountNotFound" } }) }, 0)).toMatchObject({ kind: "refused" });
  });

  it("sends at least once, and hands the transaction back when it stops waiting before the blockhash runs out", async () => {
    const sent = vi.fn(() => "sig");
    const error = await write({ simulateTransaction: () => ({ value: { err: null } }), sendTransaction: sent }, 0);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(error).toMatchObject({ kind: "unconfirmed", pending: { lastValidBlockHeight: 100n } });
    expect((error as AttestationSendError).pending?.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  });

  it("hands the signature to onSend after simulation and before the first send, and sends nothing when it throws (E3)", async () => {
    const sponsor = await generateKeyPairSigner();
    const wallet = await generateKeyPairSigner();
    const order: string[] = [];
    const rpcOf = () =>
      fakeRpc({
        getLatestBlockhash: () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100n } }),
        simulateTransaction: () => (order.push("simulate"), { value: { err: null } }),
        sendTransaction: () => (order.push("send"), "sig"),
      });
    const opts = { sponsor, text: PROOF, signer: wallet.address, signature: new Uint8Array(64), timeoutMs: 0 };
    const seen: string[] = [];
    const error = await writeAttestation({ ...opts, rpc: rpcOf(), onSend: async (signature) => void (order.push("onSend"), seen.push(signature)) }).catch((e: unknown) => e);
    expect(order).toEqual(["simulate", "onSend", "send"]);
    // The signature onSend saw is the transaction's own.
    expect(seen).toEqual([(error as AttestationSendError).pending!.signature]);

    order.length = 0;
    const refused = new Error("the log cannot be written");
    const thrown = await writeAttestation({ ...opts, rpc: rpcOf(), onSend: async () => Promise.reject(refused) }).catch((e: unknown) => e);
    expect(thrown).toBe(refused);
    expect(order).toEqual(["simulate"]);

    // A transaction refused in simulation never reaches onSend.
    const onSend = vi.fn(async () => {});
    const rpc = fakeRpc({
      getLatestBlockhash: () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100n } }),
      simulateTransaction: () => ({ value: { err: "AccountNotFound" } }),
    });
    expect(await writeAttestation({ ...opts, rpc, onSend }).catch((e: unknown) => e)).toMatchObject({ kind: "unfunded" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps waiting through a failed status read once the transaction is out", async () => {
    let reads = 0;
    const result = await write(
      {
        simulateTransaction: () => ({ value: { err: null } }),
        sendTransaction: () => "sig",
        getSignatureStatuses: () => {
          reads++;
          if (reads === 1) throw new Error("HTTP 429");
          return { value: [{ err: null, confirmationStatus: "confirmed" }] };
        },
        getBlockHeight: () => 50n,
      },
      5_000,
    );
    expect(reads).toBe(2);
    expect(result).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  });
});
