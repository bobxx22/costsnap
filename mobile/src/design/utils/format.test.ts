import { describe, expect, it } from "vitest";
import { formatCount, formatProofCount, isTransactionSignature, looksLikeEmail } from "./format";

const SIGNATURE = "5hJm7Ue2nTr1wPk7sLcV3yBd9fMzA4aX6oQ2iE8tR5wS1vU3xZ7bC9dFrgH2jK4LM6nP8qRVsT2uV4wX6yZ8aBcD";

describe("isTransactionSignature", () => {
  it("takes 64 to 90 base58 characters, with spaces around", () => {
    expect(isTransactionSignature(SIGNATURE)).toBe(true);
    expect(isTransactionSignature(` ${SIGNATURE}\n`)).toBe(true);
    expect(isTransactionSignature(SIGNATURE.slice(0, 64))).toBe(true);
    expect(isTransactionSignature(`${SIGNATURE}23`)).toBe(true);
  });

  it("refuses other lengths and characters outside base58", () => {
    expect(isTransactionSignature("")).toBe(false);
    expect(isTransactionSignature(SIGNATURE.slice(0, 63))).toBe(false);
    expect(isTransactionSignature(`${SIGNATURE}234`)).toBe(false);
    for (const bad of ["0", "O", "I", "l", "-", " "]) {
      expect(isTransactionSignature(`${SIGNATURE.slice(0, 70)}${bad}${SIGNATURE.slice(0, 5)}`)).toBe(false);
    }
    expect(isTransactionSignature(`https://explorer.solana.com/tx/${SIGNATURE}`)).toBe(false);
  });
});

describe("looksLikeEmail", () => {
  it("accepts a name, @ and a domain with a dot", () => {
    expect(looksLikeEmail("name@example.com")).toBe(true);
    expect(looksLikeEmail("  first.last+proofs@mail.example.org ")).toBe(true);
  });

  it("flags what cannot be an address", () => {
    expect(looksLikeEmail("")).toBe(false);
    expect(looksLikeEmail("name@example")).toBe(false);
    expect(looksLikeEmail("@example.com")).toBe(false);
    expect(looksLikeEmail("name example@mail.com")).toBe(false);
    expect(looksLikeEmail("name@@example.com")).toBe(false);
  });
});

describe("formatCount and formatProofCount", () => {
  it("groups thousands and never shows a broken number", () => {
    expect(formatCount(123456)).toBe("123,456");
    expect(formatCount(0)).toBe("0");
    expect(formatCount(Number.NaN)).toBe("0");
    expect(formatCount(-3)).toBe("0");
  });

  it("says proof or proofs", () => {
    expect(formatProofCount(1)).toBe("1 proof");
    expect(formatProofCount(0)).toBe("0 proofs");
    expect(formatProofCount(1204)).toBe("1,204 proofs");
  });
});
