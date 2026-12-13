import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BAD_REQUEST, failure, parseBody, refuseForeign, success } from "./api-route";

const FOREIGN = { kind: "unknown" as const, message: "Only from the app.", retryable: false };

function request(body: string | null, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/x", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("route helpers", () => {
  it("answer JSON that is never cached, with the error code when there is one", async () => {
    const ok = success({ stored: true });
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ ok: true, stored: true });
    const refused = failure(BAD_REQUEST, 409, "receipt_missing");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ ok: false, code: "receipt_missing", error: BAD_REQUEST });
    expect(await failure(BAD_REQUEST, 400).json()).toEqual({ ok: false, error: BAD_REQUEST });
  });

  it("refuse other sites' pages and bodies not declared as JSON", async () => {
    expect(refuseForeign(request("{}"), FOREIGN)).toBeNull();
    const cross = refuseForeign(request("{}", { "sec-fetch-site": "cross-site" }), FOREIGN)!;
    expect(cross.status).toBe(403);
    expect((await cross.json()).error).toEqual(FOREIGN);
    expect(refuseForeign(request("{}", { origin: "https://elsewhere.example" }), FOREIGN)!.status).toBe(403);
    expect(refuseForeign(request("{}", { "content-type": "text/plain" }), FOREIGN)!.status).toBe(415);
  });

  it("read a body that fits the schema; an empty one counts as {}", async () => {
    const schema = z.object({ proof: z.string() });
    expect(await parseBody(request('{"proof":"abc","extra":1}'), 100, schema)).toEqual({ ok: true, body: { proof: "abc" } });
    expect(await parseBody(request(null), 100, z.object({}))).toEqual({ ok: true, body: {} });
    for (const [body, status] of [
      ['{"proof":1}', 400],
      ["{", 400],
      ["[]", 400],
      [JSON.stringify({ proof: "x".repeat(200) }), 413],
    ] as const) {
      const res = await parseBody(request(body), 100, schema);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.response.status).toBe(status);
    }
  });
});
