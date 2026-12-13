/**
 * Checks shared by the API routes before a request may spend anything.
 *
 * The app sends JSON with Content-Type application/json and neither Origin nor Sec-Fetch-Site. A page on
 * another site can still make its visitors' browsers send "simple" cross-site POSTs (text/plain, no preflight)
 * that spend the server's credits even though the page never reads the answer; these checks refuse them.
 */

/** A request a browser sent from another site's page. */
export function fromAnotherSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (req.headers.get("host") ?? new URL(req.url).host);
  } catch {
    return true;
  }
}

/**
 * Whether the body is declared as JSON. A cross-site page can only send application/json after a CORS preflight,
 * which this server never answers, so requiring it shuts out the preflight-free kinds of POST.
 */
export function declaresJson(req: Request): boolean {
  const type = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return type === "application/json";
}

/** The body as text, or null once it grows past `max` bytes (whatever Content-Length said). */
export async function readBody(req: Request, max: number): Promise<string | null> {
  const bytes = await readBodyBytes(req, max);
  return bytes === null ? null : Buffer.from(bytes).toString("utf8");
}

/** The body exactly as sent (for signatures over the raw bytes), or null once it grows past `max` bytes. */
export async function readBodyBytes(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}
