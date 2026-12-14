// Copies server settings from an env file into the linked Vercel project without printing any value.
//
//   node scripts/push-env.mjs <env file> [--sponsor <sponsor key file>] [--env production] [--only A,B,C]
//
// Run in server/ after `npx vercel login` and `npx vercel link`. Each value goes to `vercel env add` on stdin.
// Variables already set in Vercel are replaced. SUPABASE_DB_URL is never pushed: only scripts/migrate.mjs uses it.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { parseEnv } from "node:util";

const args = process.argv.slice(2);
const envFile = args[0];
if (!envFile) throw new Error("usage: node scripts/push-env.mjs <env file> [--sponsor <file>] [--env production]");
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const target = option("env") ?? "production";
const values = parseEnv(fs.readFileSync(envFile, "utf8"));
const sponsorFile = option("sponsor");
if (sponsorFile) values.SOLANA_SPONSOR_SECRET = fs.readFileSync(sponsorFile, "utf8").trim();

const NAMES = [
  "COINGECKO_API_KEY",
  "HELIUS_API_KEY",
  "CLAUDE_API_KEY",
  "SOLANA_SPONSOR_SECRET",
  "SOLANA_NETWORK",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "PUBLIC_BASE_URL",
  "AI_BUDGET_DAILY_USD",
  "ATTEST_DAILY_LIMIT",
  "SAMPLE_ATTEST_DAILY_LIMIT",
  "MATCH_DAILY_LIMIT",
  "COINGECKO_DAILY_CALLS",
  "MEMO_PROGRAM",
  "SPONSOR_ADDRESSES",
  "ALLOW_DEMO_PAYER",
  "TELEGRAM_BOT_TOKEN",
  "DIDIT_API_KEY",
  "DIDIT_WORKFLOW_ID",
  "DIDIT_WEBHOOK_SECRET",
  "DIDIT_TEST_MODE",
  "CRON_SECRET",
];

const vercel = (cliArgs, input) =>
  spawnSync("npx", ["vercel", ...cliArgs], { input, encoding: "utf8", shell: process.platform === "win32" });

const only = option("only")?.split(",").map((n) => n.trim()).filter(Boolean);
for (const name of only ? NAMES.filter((n) => only.includes(n)) : NAMES) {
  const value = values[name]?.trim();
  if (!value) {
    console.log(`skip   ${name} (not in the file)`);
    continue;
  }
  vercel(["env", "rm", name, target, "--yes"]);
  const res = vercel(["env", "add", name, target], value);
  console.log(`${res.status === 0 ? "set   " : "FAILED"} ${name}`);
}
