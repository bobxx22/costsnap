// Creates the fee-payer key for proofs and prints only its public address.
//
//   node scripts/new-sponsor.mjs <output file>
//
// The file is a solana-keygen style JSON array (64 bytes). Keep it outside the repository; put its content
// into SOLANA_SPONSOR_SECRET on the server, and send a little SOL to the printed address.

import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getBase58Decoder } from "@solana/kit";

const out = process.argv[2];
if (!out) throw new Error("usage: node scripts/new-sponsor.mjs <output file>");
if (fs.existsSync(out)) throw new Error(`${out} exists; not overwriting a key`);

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const seed = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
const pub = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
const secret = [...seed, ...pub];

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(secret), { mode: 0o600 });
console.log(getBase58Decoder().decode(pub));
