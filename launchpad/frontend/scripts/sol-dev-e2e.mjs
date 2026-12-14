// DEVNET ONLY: launch → buy → sell → creator claim through the LOCKEY /api/sol endpoints, signing with a test keypair
// the way Phantom would. Usage (dev server running): node scripts/sol-dev-e2e.mjs <keypair.json> [http://127.0.0.1:3300]
import fs from "node:fs";
import { Keypair, Transaction, Connection } from "@solana/web3.js";

const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.argv[2], "utf8"))));
const BASE = process.argv[3] || "http://127.0.0.1:3300";
process.loadEnvFile(".env.local");
const key = process.env.HELIUS_API_KEY;
const conn = new Connection(key ? `https://devnet.helius-rpc.com/?api-key=${key}` : "https://api.devnet.solana.com", "confirmed");
const me = kp.publicKey.toBase58();

async function api(path, body) {
  const r = await fetch(BASE + "/api/sol/" + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(`${path}: ${j.error || r.status}`);
  return j;
}
async function signSend(b64) {
  const t = Transaction.from(Buffer.from(b64, "base64"));
  t.partialSign(kp);
  const sig = await conn.sendRawTransaction(t.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  return sig;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cfg = await api("config");
if (cfg.cluster !== "devnet") throw new Error("Refusing: server is not on devnet");

const launch = await api("launch", {
  name: "Lockey Sol Test", symbol: "LKYS", description: "LOCKEY Solana devnet E2E", creator: me, feeBps: 150, devBuySol: 0.05,
  image: "ipfs://bafkreib4aik2mqupixchdmk74hjtlrq3ah4m5whfv6ur4wn6jwzrc3wld4", twitter: "https://x.com/lockey",
});
console.log("launch", launch.mint, await signSend(launch.tx));

let coin;
for (let i = 0; i < 20 && !coin; i++) { await sleep(3000); coin = await api(`coin/${launch.mint}`).catch(() => null); }
if (!coin) throw new Error("coin never showed up on the board");
console.log("on board:", coin.symbol, "feeBps", coin.feeBps, "mcap", coin.mcapSol.toFixed(3), "SOL");

const buy = await api(`coin/${launch.mint}/quote?side=buy&amount=0.1&slippage=10&wallet=${me}`);
console.log("buy ~", buy.out.toFixed(0), "tokens", await signSend(buy.tx));
const bal = await api(`coin/${launch.mint}/balance?wallet=${me}`);
const sell = await api(`coin/${launch.mint}/quote?side=sell&amount=${Math.floor(bal.tokens / 2)}&slippage=10&wallet=${me}`);
console.log("sell ~", sell.out.toFixed(5), "SOL", await signSend(sell.tx));

let mine;
for (let i = 0; i < 12 && !(mine?.unclaimed > 0); i++) { // fees show after the next pool refresh (15 s)
  await sleep(5000);
  mine = (await api(`creator/${me}`)).coins.find((c) => c.mint === launch.mint);
}
console.log("creator unclaimed:", mine?.unclaimed);
if (!(mine?.unclaimed > 0)) throw new Error("creator fees never showed up");
const before = await conn.getBalance(kp.publicKey);
const claim = await api("creator-claim", { wallet: me, pools: [coin.pool] });
for (const tx of claim.txs) console.log("claim", await signSend(tx));
console.log("claimed (SOL, minus tx fee):", ((await conn.getBalance(kp.publicKey)) - before) / 1e9);
const after = (await api(`coin/${launch.mint}`)).trades.length;
console.log("trades indexed:", after);
fs.writeFileSync("../../dev/sol-test-mint.txt", launch.mint + "\n");
process.exit(0);
