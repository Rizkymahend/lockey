// DEVNET ONLY: create the three LOCKEY Meteora DBC fee configs (1 / 1.5 / 2%) with a local test keypair.
// On mainnet the configs are created by your own fee wallet (Phantom) through /api/sol/admin/config instead.
// Usage (from launchpad/frontend): node scripts/sol-dev-configs.mjs <keypair.json>
import fs from "node:fs";
import { Keypair, Transaction } from "@solana/web3.js";

process.loadEnvFile(".env.local");
if (process.env.SOLANA_CLUSTER === "mainnet") throw new Error("Refusing to run on mainnet: use the admin flow with your fee wallet.");

const { prepareConfig, adoptConfig } = await import("../src/server/solana/api.js");
const { conn } = await import("../src/server/solana/sol.js");
const { configOf } = await import("../src/server/solana/settings.js");
const { TIERS } = await import("../src/server/solana/curve.js");

const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.argv[2], "utf8"))));
const wallet = kp.publicKey.toBase58();
console.log("fee wallet (devnet):", wallet, "balance:", (await conn.getBalance(kp.publicKey)) / 1e9, "SOL");

for (const { feeBps } of TIERS) {
  if (configOf(feeBps)?.address) { console.log(feeBps, "bps: already", configOf(feeBps).address); continue; }
  const { tx, address } = await prepareConfig(wallet, feeBps);
  const t = Transaction.from(Buffer.from(tx, "base64"));
  t.partialSign(kp);
  const sig = await conn.sendRawTransaction(t.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  await adoptConfig(address);
  console.log(feeBps, "bps config:", address, "tx", sig);
}
process.exit(0);
