// Solana connection, Meteora DBC client and small helpers shared by the server.
import { Connection, PublicKey, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { DynamicBondingCurveClient, createDbcProgram, DYNAMIC_BONDING_CURVE_PROGRAM_ID } from "@meteora-ag/dynamic-bonding-curve-sdk";
import bs58 from "bs58";

export const CLUSTER = process.env.SOLANA_CLUSTER === "mainnet" ? "mainnet" : "devnet";
const KEY = (process.env.HELIUS_API_KEY || "").trim();
export const RPC_URL = process.env.RPC_URL
  || (KEY ? `https://${CLUSTER}.helius-rpc.com/?api-key=${KEY}` : CLUSTER === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");
export const HAS_KEY = Boolean(KEY || process.env.RPC_URL);
export const CHAIN = CLUSTER === "mainnet" ? "solana:mainnet" : "solana:devnet";

export const conn = new Connection(RPC_URL, { commitment: "confirmed", disableRetryOnRateLimit: true }); // 429s surface instead of endless retries; pools.js backs off
export const dbc = new DynamicBondingCurveClient(conn, "confirmed");
export const program = createDbcProgram(conn, "confirmed");
export const DBC_ID = new PublicKey(DYNAMIC_BONDING_CURVE_PROGRAM_ID);

export const solscan = (kind, id) => `https://solscan.io/${kind}/${id}${CLUSTER === "devnet" ? "?cluster=devnet" : ""}`;
export const isAddress = (s) => { try { return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s)) && Boolean(new PublicKey(String(s))); } catch { return false; } };
export const pk = (s) => new PublicKey(String(s));

// Priority fee so transactions land when the network is busy (micro-lamports per compute unit).
const PRIORITY = Number(process.env.PRIORITY_MICROLAMPORTS || 50_000);

// Turn an SDK transaction into base64 for the browser wallet: fresh blockhash, the user as fee payer,
// extra keypairs (new mint / config) signed here. The wallet adds the user's signature and sends it.
export async function forWallet(tx, feePayer, signers = []) {
  const t = new Transaction();
  if (!tx.instructions.some((i) => i.programId.equals(ComputeBudgetProgram.programId))) {
    t.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY }));
  }
  t.add(...tx.instructions);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  t.recentBlockhash = blockhash;
  t.feePayer = pk(feePayer);
  if (signers.length) t.partialSign(...signers);
  return { tx: t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), lastValidBlockHeight };
}

// Events are emitted through a self-CPI (emit_cpi): find them in the inner instructions of a transaction.
const EVENT_TAG = Buffer.from("e445a52e51cb9a1d", "hex"); // anchor event-ix tag (sha256("anchor:event")[..8], little endian)
export function eventsOf(tx) {
  const out = [];
  const keys = tx.transaction.message.staticAccountKeys || tx.transaction.message.accountKeys;
  const all = [...keys, ...(tx.meta?.loadedAddresses?.writable || []), ...(tx.meta?.loadedAddresses?.readonly || [])].map(String);
  for (const group of tx.meta?.innerInstructions || []) {
    for (const ix of group.instructions) {
      if (all[ix.programIdIndex] !== DBC_ID.toBase58()) continue;
      const data = Buffer.from(bs58.decode(ix.data));
      if (data.length < 16 || !data.subarray(0, 8).equals(EVENT_TAG)) continue;
      try { const ev = program.coder.events.decode(data.subarray(8).toString("base64")); if (ev) out.push(ev); } catch { /* not ours */ }
    }
  }
  return { events: out, signer: all[0] };
}
