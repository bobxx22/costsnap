import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SAMPLE } from "./sample";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("the sample receipt", () => {
  // A sample proof names SAMPLE.receiptHash, and the app signs only a text naming the file it holds: the three must
  // stay the same bytes, or every judge's signature would be refused.
  it("is the same file on the website, in the app and in the proof", () => {
    const web = readFileSync(new URL("../../public/sample-receipt.png", import.meta.url));
    expect(sha256(web)).toBe(SAMPLE.receiptHash);
    const app = readFileSync(new URL("../../../mobile/src/sample-receipt-data.ts", import.meta.url), "utf8");
    const base64 = /["'`]([A-Za-z0-9+/=]{1000,})["'`]/.exec(app)?.[1];
    expect(base64).toBeDefined();
    expect(sha256(Buffer.from(base64!, "base64"))).toBe(SAMPLE.receiptHash);
    const asset = readFileSync(new URL("../../../mobile/assets/sample/sample-receipt.png", import.meta.url));
    expect(sha256(asset)).toBe(SAMPLE.receiptHash);
  });
});
