// Applies supabase/schema.sql to the database named by SUPABASE_DB_URL in an env file, without printing the URL.
//
//   node scripts/migrate.mjs <env file>
//
// Run in server/. The whole file goes in one simple-protocol query; running it again changes nothing. Afterwards it
// prints only the costsnap_ tables and costsnap- buckets it finds.

import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import postgres from "postgres";

const envFile = process.argv[2];
if (!envFile) {
  console.error("usage: node scripts/migrate.mjs <env file>");
  process.exit(2);
}
const url = parseEnv(fs.readFileSync(envFile, "utf8")).SUPABASE_DB_URL?.trim();
if (!url) {
  console.error("SUPABASE_DB_URL is not in the file");
  process.exit(2);
}

/** Error text with the URL and its password taken out, in case a driver message repeats them. */
function redact(text) {
  let out = String(text).split(url).join("<database url>");
  try {
    const password = decodeURIComponent(new URL(url).password);
    if (password) out = out.split(password).join("<password>");
  } catch {
    // Not a URL the parser knows: the whole string is already taken out.
  }
  return out;
}

const schema = fs.readFileSync(path.join(import.meta.dirname, "..", "supabase", "schema.sql"), "utf8");
// TLS when the server offers it (Supabase does; a local stack does not), unless the URL says otherwise.
const sql = postgres(url, {
  ...(/[?&]sslmode=/.test(url) ? {} : { ssl: "prefer" }),
  max: 1,
  connect_timeout: 20,
  onnotice: () => {},
});

try {
  await sql.unsafe(schema);
  const tables = await sql`
    select table_name as name from information_schema.tables
    where table_schema = 'public' and table_name like 'costsnap\_%' order by 1`;
  const buckets = await sql`select id as name from storage.buckets where id like 'costsnap-%' order by 1`;
  console.log(`tables: ${tables.map((t) => t.name).join(", ") || "(none)"}`);
  console.log(`buckets: ${buckets.map((b) => b.name).join(", ") || "(none)"}`);
} catch (err) {
  console.error(`migration failed: ${redact(err?.code ? `${err.code} ${err.message}` : err?.message ?? err)}`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});
}
