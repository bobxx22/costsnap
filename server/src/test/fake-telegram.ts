/**
 * For tests: a fake Telegram Bot API on 127.0.0.1. TELEGRAM_API_URL points the bot's code at it, so its real HTTP
 * calls (JSON and multipart uploads) run without ever reaching Telegram. The token and the bot are made up.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";

export const FAKE_BOT_TOKEN = "123456789:made-up-token-for-tests_only";
export const FAKE_BOT_NAME = "costsnap_test_bot";

export interface TelegramCall {
  method: string;
  /** The token in the call's path. */
  token: string;
  /** JSON parameters, or the text fields of a multipart call. */
  params: Record<string, unknown>;
  /** The files of a multipart call, by field. */
  files: Record<string, { name: string; type: string; bytes: Uint8Array }>;
}

export interface FakeTelegram {
  url: string;
  calls: TelegramCall[];
  /** The calls of one method. */
  of(method: string): TelegramCall[];
  /** The next `times` calls of `method` fail with this HTTP status, as Telegram answers. */
  fail(method: string, status: number, times?: number): void;
  /** The webhook as setWebhook last left it. */
  webhook: { url: string; secret: string | null };
  close(): Promise<void>;
}

const DESCRIPTIONS: Record<number, string> = {
  400: "Bad Request: something about this call",
  403: "Forbidden: bot was blocked by the user",
  429: "Too Many Requests: retry after 5",
  500: "Internal Server Error",
};

export async function startFakeTelegram(opts: { webhookUrl?: string } = {}): Promise<FakeTelegram> {
  const calls: TelegramCall[] = [];
  const failures = new Map<string, Array<number>>();
  const webhook = { url: opts.webhookUrl ?? "", secret: null as string | null };
  let messageId = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        const match = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? "");
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (!match) return send(404, { ok: false, error_code: 404, description: "Not Found" });
        const [, token, method] = match as unknown as [string, string, string];
        const raw = Buffer.concat(chunks);
        const type = req.headers["content-type"] ?? "";
        const call: TelegramCall = { method, token, params: {}, files: {} };
        if (type.startsWith("multipart/form-data")) {
          const form = await new Request("http://fake.telegram/", { method: "POST", headers: { "content-type": type }, body: raw }).formData();
          for (const [key, value] of form.entries()) {
            // Multipart sends line breaks as CRLF; Telegram drops every CR from texts it receives.
            if (typeof value === "string") call.params[key] = value.replace(/\r/g, "");
            else call.files[key] = { name: value.name, type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) };
          }
        } else if (raw.length > 0) {
          call.params = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        }
        calls.push(call);

        const planned = failures.get(method);
        if (planned && planned.length > 0) {
          const status = planned.shift()!;
          return send(status, { ok: false, error_code: status, description: DESCRIPTIONS[status] ?? "Error" });
        }
        switch (method) {
          case "getWebhookInfo":
            return send(200, { ok: true, result: { url: webhook.url, has_custom_certificate: false, pending_update_count: 0 } });
          case "setWebhook":
            webhook.url = String(call.params.url ?? "");
            webhook.secret = typeof call.params.secret_token === "string" ? call.params.secret_token : null;
            return send(200, { ok: true, result: true, description: "Webhook was set" });
          case "setMyCommands":
          case "setMyDescription":
          case "setMyShortDescription":
            return send(200, { ok: true, result: true });
          case "getMe":
            return send(200, { ok: true, result: { id: 123456789, is_bot: true, first_name: "CostSnap", username: FAKE_BOT_NAME } });
          case "sendMessage":
          case "sendPhoto":
          case "sendDocument":
            return send(200, { ok: true, result: { message_id: ++messageId, chat: { id: Number(call.params.chat_id) } } });
          default:
            return send(404, { ok: false, error_code: 404, description: "Not Found: method not found" });
        }
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("TELEGRAM_API_URL", url);
  vi.stubEnv("TELEGRAM_BOT_TOKEN", FAKE_BOT_TOKEN);

  return {
    url,
    calls,
    of: (method) => calls.filter((c) => c.method === method),
    fail: (method, status, times = 1) => failures.set(method, [...(failures.get(method) ?? []), ...Array<number>(times).fill(status)]),
    webhook,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
