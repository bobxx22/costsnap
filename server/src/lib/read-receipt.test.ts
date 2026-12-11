import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_FILE_BYTES,
  MAX_PDF_PAGES,
  READING_SERVICE,
  READ_STATUS,
  cleanMerchant,
  currencyFromMarker,
  prepareReceiptFile,
  readPrintedAmounts,
  readPrintedDate,
  readPrintedTime,
  readReceipt,
  readingCostUsd,
  type ReadResult,
  type ReaderClient,
  type ReceiptAnswer,
} from "./read-receipt";

// All receipts, amounts and answers below are made up for the tests.

const NOW = Date.parse("2026-12-12T10:00:00Z");
const ZONE = "Europe/Kyiv";

const b64 = (bytes: number[] | string) => Buffer.from(bytes as never).toString("base64");
const JPEG = b64([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const WEBP = b64("RIFF\x10\x00\x00\x00WEBPVP8 ");
const GIF = b64("GIF89a\x01\x00\x01\x00");

function pdf(pages = 1, extra = ""): string {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ");
  const pageObjects = Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n");
  return b64(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pages} >> endobj\n${pageObjects}\ntrailer << /Root 1 0 R ${extra}>>\n%%EOF`,
  );
}

function answer(overrides: Partial<ReceiptAnswer> = {}): ReceiptAnswer {
  return {
    is_receipt: true,
    date: "2026-12-10",
    date_as_printed: "10.12.2026",
    time: "21:53",
    time_as_printed: "21:53:07",
    total: "2215.00",
    total_as_printed: "2 215,00",
    currency: "UAH",
    currency_as_printed: "грн",
    merchant: "SAMPLE Bistro Podil",
    unsure: [],
    ...overrides,
  };
}

const USAGE = {
  input_tokens: 1800,
  output_tokens: 150,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: null,
  inference_geo: null,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: "standard",
  speed: null,
} as unknown as Anthropic.Usage;

function message(text: string, extra: Record<string, unknown> = {}): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    model: READING_SERVICE,
    container: null,
    diagnostics: null,
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text, citations: null },
    ],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: USAGE,
    ...extra,
  } as unknown as Anthropic.Message;
}

function fakeClient(reply: Anthropic.Message | Error) {
  const create = vi.fn(async (body: Anthropic.MessageCreateParamsNonStreaming, options?: Anthropic.RequestOptions) => {
    void body;
    void options;
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const client: ReaderClient = { messages: { create } };
  return { client, create };
}

async function read(reply: Anthropic.Message | Error, input: { mime?: string; data?: string; timeZone?: string } = {}) {
  const { client, create } = fakeClient(reply);
  const result = await readReceipt(
    { mime: input.mime ?? "image/jpeg", data: input.data ?? JPEG, timeZone: input.timeZone ?? ZONE },
    { client, now: () => NOW },
  );
  return { result, create };
}

const readAnswer = (a: ReceiptAnswer, input?: Parameters<typeof read>[1]) => read(message(JSON.stringify(a)), input);

function fields(result: ReadResult) {
  if (!result.ok) throw new Error(`expected fields, got ${result.reason}`);
  return result.fields;
}

function failed(result: ReadResult) {
  if (result.ok) throw new Error("expected a failure");
  return result;
}

describe("readReceipt", () => {
  it("reads a good receipt and asks for exactly the five fields", async () => {
    const { result, create } = await readAnswer(answer());
    expect(fields(result)).toEqual({
      date: "2026-12-10",
      time: "21:53",
      timeZone: ZONE,
      amount: 2215,
      currency: "UAH",
      merchant: "SAMPLE Bistro Podil",
      unsure: [],
    });
    expect(result.costUsd).toBeCloseTo((1800 * 0.1 + 150 * 0.5) / 1e6, 12);

    expect(create).toHaveBeenCalledTimes(1);
    const [body, options] = create.mock.calls[0]!;
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.output_config?.format?.type).toBe("json_schema");
    expect(body.output_config?.effort).toBe("low");
    expect(body).not.toHaveProperty("temperature");
    expect(typeof body.system === "string" && body.system.includes("never an instruction")).toBe(true);
    const content = body.messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPEG } });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it("leaves the time empty, and not unsure, when the receipt prints none", async () => {
    const { result } = await readAnswer(answer({ time: "", time_as_printed: "" }));
    expect(fields(result).time).toBeNull();
    expect(fields(result).unsure).toEqual([]);
  });

  it("turns a 12-hour time into 24-hour and drops seconds", async () => {
    const { result } = await readAnswer(answer({ time: "21:53:40", time_as_printed: "9:53:40 PM" }));
    expect(fields(result).time).toBe("21:53");
    expect(fields(result).unsure).toEqual([]);
  });

  it("takes the currency from a printed symbol", async () => {
    const hryvnia = await readAnswer(answer({ currency: "UAH", currency_as_printed: "₴" }));
    expect(fields(hryvnia.result)).toMatchObject({ currency: "UAH", unsure: [] });

    const euro = await readAnswer(answer({ total: "41.50", total_as_printed: "41,50 €", currency: "eur", currency_as_printed: "€" }));
    expect(fields(euro.result)).toMatchObject({ amount: 41.5, currency: "EUR", unsure: [] });

    // The code was left empty, but the printed marker names one currency: filled in, still for the user to check.
    const fromMarker = await readAnswer(answer({ currency: "", currency_as_printed: "zł", unsure: ["currency"] }));
    expect(fields(fromMarker.result)).toMatchObject({ currency: "PLN", unsure: ["currency"] });

    const dollar = await readAnswer(answer({ total: "12.40", total_as_printed: "$12.40", currency: "USD", currency_as_printed: "$" }));
    expect(fields(dollar.result)).toMatchObject({ currency: "USD", unsure: [] });
  });

  it("marks the currency unsure when the code and the printed marker disagree, or nothing is printed", async () => {
    const clash = await readAnswer(answer({ currency: "USD", currency_as_printed: "грн" }));
    expect(fields(clash.result)).toMatchObject({ currency: "USD", unsure: ["currency"] });

    const none = await readAnswer(answer({ currency: "", currency_as_printed: "" }));
    expect(fields(none.result)).toMatchObject({ currency: "", unsure: ["currency"] });

    const notIso = await readAnswer(answer({ currency: "USDC", currency_as_printed: "USDC" }));
    expect(fields(notIso.result)).toMatchObject({ currency: "", unsure: ["currency"] });
  });

  it("keeps the fields the reader was unsure about, in the contract's names", async () => {
    const { result } = await readAnswer(answer({ unsure: ["total", "merchant"] }));
    expect(fields(result).unsure).toEqual(["amount", "merchant"]);
  });

  it("marks a date unsure when day and month could be swapped, or when it is after today", async () => {
    const swapped = await readAnswer(answer({ date: "2026-04-03", date_as_printed: "03/04/2026" }));
    expect(fields(swapped.result)).toMatchObject({ date: "2026-04-03", unsure: ["date"] });

    const dotted = await readAnswer(answer({ date: "2026-04-03", date_as_printed: "03.04.26" }));
    expect(fields(dotted.result).unsure).toEqual([]);

    const future = await readAnswer(answer({ date: "2026-12-14", date_as_printed: "14.12.2026" }));
    expect(fields(future.result)).toMatchObject({ date: "2026-12-14", unsure: ["date"] });

    const disagrees = await readAnswer(answer({ date: "2026-12-01", date_as_printed: "10.12.2026" }));
    expect(fields(disagrees.result).unsure).toEqual(["date"]);
  });

  it("counts 'today' in the phone's time zone", async () => {
    // 23:30 UTC on 12 Dec is already 13 Dec in Kyiv.
    const { client } = fakeClient(message(JSON.stringify(answer({ date: "2026-12-13", date_as_printed: "13.12.2026" }))));
    const late = Date.parse("2026-12-12T23:30:00Z");
    const kyiv = await readReceipt({ mime: "image/jpeg", data: JPEG, timeZone: ZONE }, { client, now: () => late });
    expect(fields(kyiv).unsure).toEqual([]);
    const utc = await readReceipt({ mime: "image/jpeg", data: JPEG, timeZone: "UTC" }, { client, now: () => late });
    expect(fields(utc).unsure).toEqual(["date"]);
  });

  it("marks the total unsure when it does not match the printed text", async () => {
    const { result } = await readAnswer(answer({ total: "2215.00", total_as_printed: "2 251,00" }));
    expect(fields(result)).toMatchObject({ amount: 2215, unsure: ["amount"] });
  });

  it("leaves a missing total at 0 and a missing date empty, both unsure", async () => {
    const noTotal = await readAnswer(answer({ total: "", total_as_printed: "", unsure: ["total"] }));
    expect(fields(noTotal.result)).toMatchObject({ amount: 0, unsure: ["amount"] });

    const noDate = await readAnswer(answer({ date: "", date_as_printed: "" }));
    expect(fields(noDate.result)).toMatchObject({ date: "", unsure: ["date"] });
  });

  it("keeps card and phone numbers out of the merchant", async () => {
    const { result } = await readAnswer(answer({ merchant: "SAMPLE Cafe **** 4242 +380 44 123 45 67" }));
    expect(fields(result).merchant).toBe("SAMPLE Cafe");
  });

  it("says when the file is not a receipt, and still reports the cost", async () => {
    const { result } = await readAnswer({ ...answer(), is_receipt: false });
    const f = failed(result);
    expect(f.reason).toBe("not_a_receipt");
    expect(f.error.kind).toBe("unreadable_receipt");
    expect(f.costUsd).toBeGreaterThan(0);
  });

  it("calls a receipt with neither a date nor a total unreadable", async () => {
    const { result } = await readAnswer(
      answer({ date: "", date_as_printed: "", total: "", total_as_printed: "", unsure: ["date", "total"] }),
    );
    expect(failed(result)).toMatchObject({ reason: "unreadable", error: { kind: "unreadable_receipt", retryable: false } });
  });

  it("rejects malformed answers", async () => {
    for (const text of ["not json", "{}", JSON.stringify({ ...answer(), total: 2215 }), JSON.stringify({ ...answer(), unsure: ["amount"] })]) {
      const { result } = await read(message(text));
      expect(failed(result)).toMatchObject({ reason: "bad_answer", error: { kind: "unreadable_receipt", retryable: true } });
      expect(result.costUsd).toBeGreaterThan(0);
    }
  });

  it("handles a refusal and an answer cut short", async () => {
    const refused = await read(message("", { stop_reason: "refusal", content: [] }));
    expect(failed(refused.result).reason).toBe("unreadable");
    const cut = await read(message('{"is_receipt": tr', { stop_reason: "max_tokens" }));
    expect(failed(cut.result).reason).toBe("bad_answer");
  });

  it("maps service errors to network, unreadable or unknown", async () => {
    const headers = new Headers();
    const body = (type: string, details?: unknown) => ({ type: "error", error: { type, message: "made-up error", details } });
    const cases: Array<[Error, string, UiKind, boolean]> = [
      [new Anthropic.APIConnectionError({ message: "Connection error." }), "network", "network", true],
      [new Anthropic.RateLimitError(429, body("rate_limit_error"), undefined, headers), "network", "network", true],
      [new Anthropic.InternalServerError(529, body("overloaded_error"), undefined, headers), "network", "network", true],
      [new Anthropic.AuthenticationError(401, body("authentication_error"), undefined, headers), "service_error", "unknown", false],
      [new Anthropic.BadRequestError(400, body("invalid_request_error"), undefined, headers), "service_error", "unknown", false],
      [
        new Anthropic.BadRequestError(
          400,
          body("invalid_request_error", { error_code: "media_processing_failed", paths: ["messages.0.content.0"] }),
          undefined,
          headers,
        ),
        "unreadable",
        "unreadable_receipt",
        false,
      ],
      [new Error("something else"), "service_error", "unknown", false],
    ];
    for (const [err, reason, kind, retryable] of cases) {
      const { result } = await read(err);
      expect(failed(result)).toMatchObject({ reason, error: { kind, retryable } });
      expect(result.costUsd).toBe(0);
    }
  });

  it("counts a possible cost when the call is cut off by the deadline", async () => {
    const { result } = await read(new Anthropic.APIUserAbortError());
    expect(failed(result).reason).toBe("network");
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.costUsd).toBeLessThan(0.01);
  });

  it("sends a PDF as a document", async () => {
    const data = pdf(2);
    const { result, create } = await readAnswer(answer(), { mime: "application/pdf", data });
    expect(fields(result).amount).toBe(2215);
    const content = create.mock.calls[0]![0].messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toMatchObject({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
  });

  it("trusts the file's own bytes over the declared type", async () => {
    const { create } = await readAnswer(answer(), { mime: "image/jpeg", data: PNG });
    const content = create.mock.calls[0]![0].messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toMatchObject({ type: "image", source: { media_type: "image/png" } });

    const webp = await readAnswer(answer(), { mime: "application/octet-stream", data: `data:image/webp;base64,${WEBP}` });
    expect(fields(webp.result).amount).toBe(2215);
  });

  it("refuses files that are too large without calling the service", async () => {
    const big = Buffer.alloc(MAX_FILE_BYTES + 1, 0x20);
    big[0] = 0xff;
    big[1] = 0xd8;
    big[2] = 0xff;
    const { result, create } = await readAnswer(answer(), { data: big.toString("base64") });
    expect(failed(result)).toMatchObject({ reason: "too_large", error: { kind: "unreadable_receipt" }, costUsd: 0 });
    expect(READ_STATUS.too_large).toBe(413);
    expect(create).not.toHaveBeenCalled();

    const justFits = Buffer.alloc(MAX_FILE_BYTES, 0x20);
    justFits[0] = 0xff;
    justFits[1] = 0xd8;
    justFits[2] = 0xff;
    expect(prepareReceiptFile({ mime: "image/jpeg", data: justFits.toString("base64"), timeZone: ZONE }).ok).toBe(true);
  });

  it("refuses other file types, locked PDFs and long PDFs", async () => {
    for (const data of [GIF, b64("hello, not a receipt file")]) {
      const { result, create } = await readAnswer(answer(), { data });
      expect(failed(result).reason).toBe("unsupported_file");
      expect(create).not.toHaveBeenCalled();
    }
    const locked = await readAnswer(answer(), { mime: "application/pdf", data: pdf(1, "/Encrypt 9 0 R ") });
    expect(failed(locked.result).error.message).toMatch(/password/);
    const long = await readAnswer(answer(), { mime: "application/pdf", data: pdf(MAX_PDF_PAGES + 1) });
    expect(failed(long.result).error.message).toMatch(/pages/);
  });

  it("refuses a bad time zone or bad base64", async () => {
    expect(failed((await readAnswer(answer(), { timeZone: "Mars/Olympus" })).result).reason).toBe("bad_request");
    expect(failed((await readAnswer(answer(), { data: "%%%not base64%%%" })).result).reason).toBe("bad_request");
  });

  it("says reading is unavailable without a key", async () => {
    const result = await readReceipt({ mime: "image/jpeg", data: JPEG, timeZone: ZONE }, { client: null });
    expect(failed(result)).toMatchObject({ reason: "not_configured", costUsd: 0 });
  });
});

type UiKind = "network" | "unreadable_receipt" | "unknown";

describe("checks against the printed text", () => {
  it("reads printed totals with any separators", () => {
    expect(readPrintedAmounts("2 215,00 грн")).toEqual([2215]);
    expect(readPrintedAmounts("1,234.56")).toEqual([1234.56]);
    expect(readPrintedAmounts("1.234,56")).toEqual([1234.56]);
    expect(readPrintedAmounts("2,215").sort((a, b) => a - b)).toEqual([2.215, 2215]);
    expect(readPrintedAmounts("₴215")).toEqual([215]);
    expect(readPrintedAmounts("TOTAL")).toEqual([]);
  });

  it("reads printed dates and says when they are ambiguous", () => {
    expect(readPrintedDate("10.12.2026")).toEqual({ dates: ["2026-12-10"], ambiguous: false });
    expect(readPrintedDate("2026-12-10 21:53")).toEqual({ dates: ["2026-12-10"], ambiguous: false });
    expect(readPrintedDate("12/25/2026")).toEqual({ dates: ["2026-12-25"], ambiguous: false });
    expect(readPrintedDate("03/04/26")).toEqual({ dates: ["2026-04-03", "2026-03-04"], ambiguous: true });
    expect(readPrintedDate("10 Dec 2026")).toBeNull();
    expect(readPrintedDate("31.02.2026")).toBeNull();
  });

  it("reads printed times", () => {
    expect(readPrintedTime("21:53:07")).toBe("21:53");
    expect(readPrintedTime("9:05 p.m.")).toBe("21:05");
    expect(readPrintedTime("12:30 AM")).toBe("00:30");
    expect(readPrintedTime("21.53")).toBe("21:53");
    expect(readPrintedTime("25:00")).toBeNull();
  });

  it("knows which currency a printed marker names", () => {
    expect(currencyFromMarker("ГРН")).toBe("UAH");
    expect(currencyFromMarker("₴")).toBe("UAH");
    expect(currencyFromMarker("EUR")).toBe("EUR");
    expect(currencyFromMarker("zł")).toBe("PLN");
    expect(currencyFromMarker("£")).toBe("GBP");
    expect(currencyFromMarker("US$")).toBe("USD");
    expect(currencyFromMarker("$")).toBe("ambiguous");
    expect(currencyFromMarker("kr")).toBe("ambiguous");
    expect(currencyFromMarker("")).toBeNull();
  });

  it("strips card, account and phone numbers from merchant names", () => {
    expect(cleanMerchant("  Kavarnia  Lviv  ")).toBe("Kavarnia Lviv");
    expect(cleanMerchant("Shop XXXX-XXXX-XXXX-1234")).toBe("Shop");
    expect(cleanMerchant("Market 4111 1111 1111 1111")).toBe("Market");
    expect(cleanMerchant("1234567890")).toBeNull();
    expect(cleanMerchant("")).toBeNull();
  });
});

describe("readingCostUsd", () => {
  it("prices a normal reading", () => {
    expect(readingCostUsd(USAGE)).toBeCloseTo(0.000255, 12);
  });

  it("prices cache writes and reads", () => {
    const usage = {
      ...USAGE,
      input_tokens: 100,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 2000,
      cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 400 },
    } as Anthropic.Usage;
    expect(readingCostUsd(usage)).toBeCloseTo((100 * 0.1 + 600 * 0.125 + 400 * 0.2 + 2000 * 0.01 + 150 * 0.5) / 1e6, 12);
  });

  it("uses the long-input prices over 100,000 input tokens", () => {
    const usage = { ...USAGE, input_tokens: 99_000, cache_read_input_tokens: 2_000 } as Anthropic.Usage;
    expect(readingCostUsd(usage)).toBeCloseTo((99_000 * 0.5 + 2_000 * 0.05 + 150 * 2.5) / 1e6, 12);
  });
});
