import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { cronAuthorized, runPurge, type PurgeReport } from "@/lib/purge";
import { supabaseConfig } from "@/lib/supabase";

export const runtime = "nodejs";
// Every step is bounded; none starts after 240 seconds.
export const maxDuration = 300;

const NO_STORE = { "cache-control": "no-store" };
const RUN_FOR_MS = 240_000;

/**
 * The daily clean-up, called by Vercel's cron (server/vercel.json) with "Authorization: Bearer <CRON_SECRET>": anything
 * else is 401, and without CRON_SECRET it never runs. Answers and logs counts only; 500 when a step failed.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req.headers.get("authorization"), env("CRON_SECRET"))) {
    return new Response("Unauthorized", { status: 401, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
  }
  const cfg = supabaseConfig();
  if (!cfg) {
    const empty: PurgeReport = { ok: true, counts: {}, failed: [], skipped: [] };
    console.log("Purge: no storage, nothing to delete");
    return NextResponse.json(empty, { headers: NO_STORE });
  }
  const startedAt = Date.now();
  const report = await runPurge(cfg, startedAt, { deadline: startedAt + RUN_FOR_MS });
  const counts = Object.entries(report.counts).map(([what, n]) => `${what} ${n}`);
  const notes = [
    ...(report.failed.length > 0 ? [`failed: ${report.failed.join(", ")}`] : []),
    ...(report.skipped.length > 0 ? [`not reached: ${report.skipped.join(", ")}`] : []),
  ];
  console.log(`Purge: ${counts.join(", ") || "nothing"} in ${((Date.now() - startedAt) / 1000).toFixed(1)} s${notes.length > 0 ? `; ${notes.join("; ")}` : ""}`);
  return NextResponse.json(report, { status: report.failed.length > 0 ? 500 : 200, headers: NO_STORE });
}
