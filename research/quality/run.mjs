// Runs receipt + payment pairs through the server's matcher and counts right and wrong links.
//
//   node research/quality/run.mjs <cases.json> [server base URL, default http://localhost:3000] [out.json]
//
// cases.json: [{ "id": "a1", "kind": "author" | "test", "note": "...", "wallet": "<base58>",
//                "receipt": { ReceiptFields }, "expected": "<payment signature>" | null }]
// "expected": null means no payment of this wallet belongs to the receipt: any suggestion is a wrong link.
//
// Outcomes:
//   right      the suggested payment is the expected one
//   wrong      a payment was suggested and it is not the expected one (the worst case)
//   choose     nothing was suggested, the expected payment is in the list for the user to pick
//   missed     the expected payment is not in the list
//   none-ok    no payment expected and none suggested
// Only outcomes are written out, never prices or other CoinGecko data.

import fs from "node:fs";

const [casesFile, base = "http://localhost:3000", outFile] = process.argv.slice(2);
if (!casesFile) throw new Error("usage: node research/quality/run.mjs <cases.json> [base url] [out.json]");
const cases = JSON.parse(fs.readFileSync(casesFile, "utf8"));

const results = [];
for (const c of cases) {
  const started = Date.now();
  let res;
  try {
    const r = await fetch(`${base}/api/match`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": "quality-run" },
      body: JSON.stringify({ wallet: c.wallet, receipt: c.receipt, receiptHash: "0".repeat(64), sample: false }),
    });
    res = await r.json();
  } catch (e) {
    res = { ok: false, error: { kind: "network", message: String(e) } };
  }
  const ms = Date.now() - started;
  let outcome;
  let rank = null;
  if (!res.ok) {
    outcome = `error:${res.error?.kind}`;
  } else {
    const signatures = res.options.map((o) => o.candidate.payment.signature);
    rank = c.expected ? signatures.indexOf(c.expected) + 1 || null : null;
    if (c.expected === null) outcome = res.suggested ? "wrong" : "none-ok";
    else if (res.suggested === c.expected) outcome = "right";
    else if (res.suggested) outcome = "wrong";
    else if (rank) outcome = "choose";
    else outcome = "missed";
  }
  const best = res.ok ? res.options[0] : null;
  results.push({
    id: c.id,
    kind: c.kind,
    note: c.note ?? "",
    outcome,
    rank,
    options: res.ok ? res.options.length : 0,
    bestScore: best ? Math.round(best.candidate.score * 100) / 100 : null,
    bestReasons: best ? best.candidate.reasons : [],
    ms,
  });
  console.log(`${c.id.padEnd(8)} ${c.kind.padEnd(7)} ${outcome.padEnd(16)} rank ${String(rank ?? "-").padEnd(3)} ${ms} ms  ${c.note ?? ""}`);
}

const count = (kind, outcome) => results.filter((r) => (!kind || r.kind === kind) && r.outcome === outcome).length;
const summary = {};
for (const kind of [...new Set(results.map((r) => r.kind)), null]) {
  const label = kind ?? "all";
  const subset = results.filter((r) => !kind || r.kind === kind);
  summary[label] = {
    pairs: subset.length,
    right: count(kind, "right"),
    wrong: count(kind, "wrong"),
    choose: count(kind, "choose"),
    missed: count(kind, "missed"),
    noneOk: count(kind, "none-ok"),
    errors: subset.filter((r) => r.outcome.startsWith("error")).length,
  };
}
console.log("\n" + JSON.stringify(summary, null, 1));
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ ranAt: new Date().toISOString(), summary, results }, null, 1));
