// Live view of every coin launched with our config: pool state (polled), metadata, trades (from our config's logs), holders.
import { EventEmitter } from "node:events";
import { PublicKey } from "@solana/web3.js";
import { getPriceFromSqrtPrice, METAPLEX_PROGRAM_ID } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { conn, dbc, eventsOf, pk } from "./sol.js";
import { store } from "./store.js";
import { readIpfs, cidOf } from "./ipfs.js";
import { configAddresses, settings } from "./settings.js";

export const events = new EventEmitter();
events.setMaxListeners(0);
const meta = store("meta.json", {}); // mint -> { name, symbol, uri, image, desc, x, tg, web }
const tradeStore = store("trades.json", {}); // mint -> [trade] (newest first, capped)
const cards = new Map(); // mint -> card
const byPool = new Map(); // pool -> mint
const cfgs = new Map(); // config address -> on-chain pool config (one per fee tier)
let lastRefresh = 0, refreshError = "";
let solUsd = 0;

const MAX_TRADES = 400;
const lam = (bn) => Number(bn.toString()) / 1e9;
const g = (o, ...names) => { for (const n of names) if (o && o[n] !== undefined) return o[n]; return undefined; };

// ---------- SOL price ----------
// Chainlink SOL/USD on Ethereum, read with eth_call: CoinGecko rate-limits and some networks block exchange APIs
async function chainlinkSol() {
  const r = await fetch("https://ethereum-rpc.publicnode.com", {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(8_000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: "0x4ffC43a60e009B551865A93d232E33Fce9f01507", data: "0xfeaf968c" }, "latest"] }),
  });
  const hex = (await r.json()).result || "";
  return hex.length >= 130 ? Number(BigInt("0x" + hex.slice(66, 130))) / 1e8 : 0;
}
async function updateSolPrice() {
  try {
    const p = await chainlinkSol();
    if (p > 0) { solUsd = p; return; }
  } catch { /* try CoinGecko */ }
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd", { signal: AbortSignal.timeout(10_000) });
    const j = await r.json();
    if (j?.solana?.usd > 0) solUsd = j.solana.usd;
  } catch { /* keep last */ }
}
export const solPrice = () => solUsd;

// ---------- metadata ----------
const META_SEED = Buffer.from("metadata");
const metaPda = (mint) => PublicKey.findProgramAddressSync([META_SEED, new PublicKey(METAPLEX_PROGRAM_ID).toBuffer(), pk(mint).toBuffer()], new PublicKey(METAPLEX_PROGRAM_ID))[0];
function parseMetaplex(data) {
  // key u8 | update authority 32 | mint 32 | name (u32 len + bytes) | symbol | uri
  let o = 65;
  const str = () => { const n = data.readUInt32LE(o); o += 4; const s = data.subarray(o, o + n).toString("utf8").replace(/\0+$/, ""); o += n; return s.trim(); };
  return { name: str(), symbol: str(), uri: str() };
}
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, n);
const safeUrl = (u) => { try { const x = new URL(String(u)); return x.protocol === "https:" ? x.href.slice(0, 200) : ""; } catch { return ""; } };
async function loadMeta(mints) {
  const need = mints.filter((m) => !meta.data[m]);
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map(metaPda));
    for (let j = 0; j < chunk.length; j++) {
      if (!infos[j]) continue;
      const m = parseMetaplex(infos[j].data);
      meta.data[chunk[j]] = { name: clean(m.name, 32), symbol: clean(m.symbol, 10), uri: m.uri, image: "", desc: "", x: "", tg: "", web: "", json: false };
    }
  }
  // off-chain JSON (image, description, links), a few at a time
  const todo = mints.filter((m) => meta.data[m] && !meta.data[m].json && !meta.data[m].jsonTried);
  await Promise.all(todo.slice(0, 8).map(async (m) => {
    const d = meta.data[m];
    d.jsonTried = true;
    const cid = cidOf(d.uri);
    let j = null;
    try {
      if (cid) { const buf = await readIpfs(cid, 64_000); j = buf && JSON.parse(buf.toString("utf8")); }
      else if (safeUrl(d.uri)) j = await (await fetch(d.uri, { signal: AbortSignal.timeout(10_000) })).json();
    } catch { j = null; }
    if (j) {
      d.json = true;
      d.image = cidOf(j.image) || safeUrl(j.image);
      d.desc = clean(j.description, 500);
      d.x = safeUrl(j.twitter || j.extensions?.twitter);
      d.tg = safeUrl(j.telegram || j.extensions?.telegram);
      d.web = safeUrl(j.website || j.extensions?.website);
    }
    delete d.jsonTried;
  }));
  meta.save();
}

// ---------- pools ----------
// SDK 2.x wraps pool accounts as { poolState }; older shapes are the state itself.
const st = (a) => a?.poolState || a;
function cardFrom(acc) {
  const p = st(acc.account), mint = p.baseMint.toBase58(), pool = acc.publicKey.toBase58();
  const price = Number(getPriceFromSqrtPrice(p.sqrtPrice, 6, 9).toString()); // SOL per token
  const cfg = cfgs.get(p.config.toBase58()) || null;
  const threshold = cfg ? lam(cfg.migrationQuoteThreshold) : 0;
  const reserve = lam(p.quoteReserve);
  const supply = cfg ? Number(cfg.postMigrationTokenSupply?.toString?.() || 0) / 1e6 || 1e9 : 1e9;
  const fees = lam(p.metrics.totalTradingQuoteFee) + lam(p.metrics.totalProtocolQuoteFee);
  const feeBps = feeBpsOf(p.config.toBase58());
  const feeRate = feeBps / 10_000;
  const m = meta.data[mint] || {};
  const prev = cards.get(mint);
  return {
    mint, pool, creator: p.creator.toBase58(), config: p.config.toBase58(), feeBps,
    name: m.name || "", symbol: m.symbol || "", image: m.image || "", desc: m.desc || "", x: m.x || "", tg: m.tg || "", web: m.web || "",
    created: Number(p.activationPoint.toString()) || prev?.created || 0,
    price, mcapSol: price * supply, reserveSol: reserve,
    progress: threshold ? Math.min(100, (reserve / threshold) * 100) : 0,
    graduated: p.isMigrated === 1 || (threshold && reserve >= threshold),
    migrated: p.isMigrated === 1,
    volSol: fees / feeRate,
    unclaimedPartner: lam(p.partnerQuoteFee), unclaimedCreator: lam(p.creatorQuoteFee),
    lastTrade: prev?.lastTrade || (tradeStore.data[mint]?.[0]?.t ?? 0),
  };
}
// fee of a config, from settings (falls back to the on-chain base fee, then 1%)
function feeBpsOf(addr) {
  for (const [bps, c] of Object.entries(settings.data.configs)) if (c?.address === addr) return Number(bps);
  const n = cfgs.get(addr)?.poolFees?.baseFee?.cliffFeeNumerator;
  return n ? Math.round(Number(n.toString()) / 1e5) : 100;
}

// ---------- pool discovery ----------
// getProgramAccounts is the fast path, but free RPCs (public devnet, many mainnet plans) refuse it.
// Fallback: read each config's transaction history, pick the pool out of EvtInitializePool, and remember it.
const known = store("pools.json", { pools: {}, cursor: {} }); // pool -> config; config -> newest signature seen
let gpaWorks = true;
export function rememberPool(pool, config) {
  if (!known.data.pools[pool]) { known.data.pools[pool] = config; known.save(); }
}
async function discoverFromHistory(config) {
  const sigs = await conn.getSignaturesForAddress(pk(config), { limit: 200, until: known.data.cursor[config] || undefined });
  if (sigs.length) { known.data.cursor[config] = sigs[0].signature; known.save(); }
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (!tx) continue;
    for (const ev of eventsOf(tx).events) {
      if (/^evtInitializePool/i.test(ev.name)) rememberPool(String(g(ev.data, "pool")), config);
    }
  }
}
async function poolsOfConfigs(addrs) {
  if (gpaWorks) {
    try {
      const list = [];
      for (const a of addrs) list.push(...(await dbc.state.getPoolsByConfig(a))); // one at a time: avoid bursts
      for (const acc of list) rememberPool(acc.publicKey.toBase58(), st(acc.account).config.toBase58());
      return list;
    } catch (e) {
      if (!/429|403|disabled|not allowed|excluded/i.test(e.message)) throw e;
      gpaWorks = false; // this RPC refuses getProgramAccounts: use history from now on
    }
  }
  for (const a of addrs) await discoverFromHistory(a);
  const pools = Object.entries(known.data.pools).filter(([, c]) => addrs.includes(c)).map(([p]) => p);
  const out = [];
  for (const p of pools) {
    const account = await dbc.state.getPool(p).catch(() => null);
    if (account) out.push({ publicKey: pk(p), account });
  }
  return out;
}

let failures = 0, nextTry = 0;
export async function refresh() {
  if (Date.now() < nextTry) return; // backing off after RPC errors (rate limits)
  const addrs = configAddresses();
  if (!addrs.length) { cards.clear(); byPool.clear(); return; }
  try {
    for (const a of addrs) if (!cfgs.has(a)) { cfgs.set(a, await dbc.state.getPoolConfig(a)); subscribe(a); }
    const list = await poolsOfConfigs(addrs);
    await loadMeta(list.map((a) => st(a.account).baseMint.toBase58()));
    const seen = new Set();
    for (const acc of list) {
      const c = cardFrom(acc);
      const isNew = !cards.has(c.mint);
      cards.set(c.mint, c); byPool.set(c.pool, c.mint); seen.add(c.mint);
      if (isNew && lastRefresh) events.emit("launch", c);
    }
    for (const m of cards.keys()) if (!seen.has(m)) cards.delete(m);
    lastRefresh = Date.now(); refreshError = ""; failures = 0;
  } catch (e) {
    refreshError = e.message;
    failures++;
    nextTry = Date.now() + Math.min(300_000, 15_000 * 2 ** failures); // 30 s, 60 s, … up to 5 min
  }
}

// ---------- trades ----------
const subs = new Map(); // config address -> onLogs id
const queue = []; const queued = new Set();
function subscribe(addr) {
  if (subs.has(addr)) return;
  subs.set(addr, conn.onLogs(pk(addr), (l) => { if (!l.err) enqueue(l.signature); }, "confirmed"));
}
function enqueue(sig) { if (queued.has(sig)) return; queued.add(sig); queue.push(sig); }
async function drainQueue() { // ~6 transactions per second at most
  const batch = queue.splice(0, 3);
  await Promise.all(batch.map(async (sig) => {
    try {
      const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      if (tx) ingest(sig, tx);
    } catch { /* dropped */ }
    setTimeout(() => queued.delete(sig), 600_000);
  }));
}

function ingest(sig, tx) {
  const { events: evs, signer } = eventsOf(tx);
  for (const ev of evs) {
    const d = ev.data, name = ev.name.replace(/^./, (c) => c.toLowerCase());
    if (/^evtSwap/.test(name)) {
      const pool = String(g(d, "pool")), mint = byPool.get(pool);
      if (!mint) { refresh(); continue; }
      const dir = Number(g(d, "tradeDirection", "trade_direction")); // 0 = token → SOL (sell), 1 = SOL → token (buy)
      const res = g(d, "swapResult", "swap_result") || {};
      let inAmt = g(res, "includedFeeInputAmount", "included_fee_input_amount") ?? g(d, "amountIn", "amount_in", "includedTransferFeeAmountIn", "included_transfer_fee_amount_in");
      let outAmt = g(res, "outputAmount", "output_amount") ?? g(d, "excludedTransferFeeAmountOut", "excluded_transfer_fee_amount_out");
      const sqrt = g(res, "nextSqrtPrice", "next_sqrt_price") ?? g(d, "nextSqrtPrice", "next_sqrt_price");
      const t = Number(String(g(d, "currentTimestamp", "current_timestamp") ?? tx.blockTime ?? 0));
      const buy = dir === 1;
      const sol = buy ? Number(String(inAmt)) / 1e9 : Number(String(outAmt)) / 1e9;
      const tokens = buy ? Number(String(outAmt)) / 1e6 : Number(String(inAmt)) / 1e6;
      const price = sqrt ? Number(getPriceFromSqrtPrice(sqrt, 6, 9).toString()) : (tokens ? sol / tokens : 0);
      addTrade(mint, { sig, t, buy, sol, tokens, price, who: signer });
    } else if (name === "evtInitializePool" || name === "evtCurveComplete") {
      refresh();
    }
  }
}
function addTrade(mint, tr) {
  const list = tradeStore.data[mint] || (tradeStore.data[mint] = []);
  if (list.some((x) => x.sig === tr.sig)) return;
  list.push(tr); list.sort((a, b) => b.t - a.t); if (list.length > MAX_TRADES) list.length = MAX_TRADES;
  tradeStore.save();
  const c = cards.get(mint);
  if (c) { c.lastTrade = Math.max(c.lastTrade, tr.t); if (tr.price) { c.price = tr.price; c.mcapSol = tr.price * 1e9; } }
  events.emit("trade", mint, tr);
}

// first visit of a token page: load its recent history from the chain
const backfilled = new Set();
export async function backfill(mint) {
  const c = cards.get(mint);
  if (!c || backfilled.has(mint)) return;
  backfilled.add(mint);
  try {
    const sigs = await conn.getSignaturesForAddress(pk(c.pool), { limit: 60 });
    const have = new Set((tradeStore.data[mint] || []).map((x) => x.sig));
    for (const s of sigs) if (!s.err && !have.has(s.signature)) enqueue(s.signature);
  } catch { backfilled.delete(mint); }
}

// ---------- holders ----------
const holderCache = new Map();
export async function holders(mint) {
  const hit = holderCache.get(mint);
  if (hit && Date.now() - hit.at < 30_000) return hit.list;
  const c = cards.get(mint);
  const r = await conn.getTokenLargestAccounts(pk(mint));
  const accs = r.value.slice(0, 20);
  const infos = await conn.getMultipleParsedAccounts(accs.map((a) => a.address));
  let vault = "";
  try { vault = st(await dbc.state.getPool(c.pool))?.baseVault?.toBase58() || ""; } catch {}
  const list = accs.map((a, i) => {
    const owner = infos.value[i]?.data?.parsed?.info?.owner || "";
    const isCurve = a.address.toBase58() === vault;
    return { a: isCurve ? c.pool : owner, pct: (Number(a.uiAmount || 0) / 1e9) * 100, tag: isCurve ? "curve" : owner === c?.creator ? "dev" : "" };
  }).filter((h) => h.a);
  holderCache.set(mint, { at: Date.now(), list });
  return list;
}

// ---------- reads ----------
export const card = (mint) => cards.get(mint) || null;
export const allCards = () => [...cards.values()];
export const tradesOf = (mint, n = 100) => (tradeStore.data[mint] || []).slice(0, n);
export const poolConfig = (addr) => (addr ? cfgs.get(addr) : cfgs.values().next().value) || null;
export const status = () => ({ configs: [...cfgs.keys()], coins: cards.size, lastRefresh, error: refreshError, queue: queue.length, solUsd });

// Loops start on the first API request (never while Next.js builds), once per process.
let started = false;
export function start() {
  if (started) return;
  started = true;
  updateSolPrice(); setInterval(updateSolPrice, 60_000);
  refresh(); setInterval(refresh, 15_000);
  setInterval(drainQueue, 500);
}
