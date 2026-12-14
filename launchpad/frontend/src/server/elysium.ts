// Server-side reads of LOCKEY's own contracts on Elysium: token list, curve stats, metadata, trades, creator fees.
import { createPublicClient, http, parseAbiItem, formatUnits, getAddress, type Address, type Log } from "viem";
import { elysiumChain, ELYSIUM_ADDRESSES, elysiumLive } from "@/config/chain";
import { ELY_FACTORY_ABI, ELY_CURVE_ABI, ELY_FEE_MANAGER_ABI, ERC20_MINI_ABI } from "@/config/abis";

const RPC = process.env.ELYSIUM_RPC_URL || process.env.NEXT_PUBLIC_ELY_RPC_URL || "https://rpc.elysium.kinetiq.xyz";
const client = createPublicClient({ chain: elysiumChain, transport: http(RPC, { batch: true, retryCount: 2 }) });

const STATUS = ["bonding", "graduated", "migrated"] as const;
const LOG_SPAN = 9_000n; // blocks per eth_getLogs call (public RPCs cap the range)
const TRADE_LOOKBACK = 200_000n; // ~5.5 h at 100 ms blocks

export type ElyMeta = { name: string; symbol: string; description: string; image: string; website: string; twitter: string; telegram: string; discord: string };
export type ElyToken = {
  token: string; curve: string; creator: string; createdAt: number;
  name: string; symbol: string; image: string; description: string;
  marketCap: number; priceHype: number; progress: number; raised: number; status: string; royaltyBps: number;
  links: { website: string; twitter: string; telegram: string; discord: string };
};
export type ElyTrade = { tx: string; block: number; buy: boolean; who: string; hype: number; tokens: number; marketCap: number };

const metaCache = new Map<string, ElyMeta>();
const recordCache = new Map<string, { curve: string; creator: string; createdAt: number }>();
let listCache: { at: number; tokens: ElyToken[] } | null = null;

export const isLive = () => elysiumLive;

const ipfsHttp = (u: string) => (u.startsWith("ipfs://") ? `https://ipfs.io/ipfs/${u.slice(7)}` : u);
const safeHttps = (u: unknown) => { try { const x = new URL(String(u)); return x.protocol === "https:" ? x.href.slice(0, 200) : ""; } catch { return ""; } };

async function loadMeta(token: Address): Promise<ElyMeta> {
  const hit = metaCache.get(token);
  if (hit) return hit;
  const [name, symbol, uri] = await Promise.all([
    client.readContract({ address: token, abi: ERC20_MINI_ABI, functionName: "name" }),
    client.readContract({ address: token, abi: ERC20_MINI_ABI, functionName: "symbol" }),
    client.readContract({ address: token, abi: ERC20_MINI_ABI, functionName: "metadataURI" }),
  ]);
  const meta: ElyMeta = { name, symbol, description: "", image: "", website: "", twitter: "", telegram: "", discord: "" };
  for (const base of ["https://ipfs.io/ipfs/", "https://gateway.pinata.cloud/ipfs/", "https://dweb.link/ipfs/"]) {
    try {
      const url = uri.startsWith("ipfs://") ? base + uri.slice(7) : safeHttps(uri);
      if (!url) break;
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json();
      meta.description = String(j.description || "").slice(0, 500);
      meta.image = /^ipfs:\/\//.test(String(j.image)) ? String(j.image) : safeHttps(j.image);
      meta.website = safeHttps(j.website);
      meta.twitter = safeHttps(j.twitter);
      meta.telegram = safeHttps(j.telegram);
      meta.discord = safeHttps(j.discord);
      metaCache.set(token, meta); // only cache once the JSON loaded, so a slow gateway is retried later
      break;
    } catch { /* next gateway */ }
  }
  return meta;
}

async function recordOf(token: Address) {
  const hit = recordCache.get(token);
  if (hit) return hit;
  const curve = await client.readContract({ address: ELYSIUM_ADDRESSES.factory, abi: ELY_FACTORY_ABI, functionName: "getCurve", args: [token] });
  const [creator, launchedAt] = await Promise.all([
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "creator" }),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "launchedAt" }),
  ]);
  const rec = { curve, creator, createdAt: Number(launchedAt) };
  recordCache.set(token, rec);
  return rec;
}

async function tokenView(token: Address): Promise<ElyToken> {
  const rec = await recordOf(token);
  const curve = rec.curve as Address;
  const [meta, mc, price, progress, raised, status, royalty] = await Promise.all([
    loadMeta(token),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "getMarketCap" }),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "getCurrentPrice" }),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "getProgress" }),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "realQuoteReserve" }),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "status" }),
    client.readContract({ address: curve, abi: ELY_CURVE_ABI, functionName: "creatorFeeBps" }),
  ]);
  return {
    token, curve: rec.curve, creator: rec.creator, createdAt: rec.createdAt,
    name: meta.name, symbol: meta.symbol, image: meta.image, description: meta.description,
    marketCap: Number(formatUnits(mc, 18)),
    priceHype: Number(formatUnits(price, 18)), // getCurrentPrice = HYPE per whole token, scaled by 1e18
    progress: Number(progress) / 100,
    raised: Number(formatUnits(raised, 18)),
    status: STATUS[Number(status)] || "bonding",
    royaltyBps: Number(royalty),
    links: { website: meta.website, twitter: meta.twitter, telegram: meta.telegram, discord: meta.discord },
  };
}

export async function listTokens(): Promise<ElyToken[]> {
  if (!elysiumLive) return [];
  if (listCache && Date.now() - listCache.at < 10_000) return listCache.tokens;
  const total = await client.readContract({ address: ELYSIUM_ADDRESSES.factory, abi: ELY_FACTORY_ABI, functionName: "totalTokens" });
  const count = Number(total);
  const offset = Math.max(0, count - 120); // newest 120
  const addrs = count ? await client.readContract({ address: ELYSIUM_ADDRESSES.factory, abi: ELY_FACTORY_ABI, functionName: "getTokens", args: [BigInt(offset), BigInt(count - offset)] }) : [];
  const tokens = (await Promise.all(addrs.map((a) => tokenView(a).catch(() => null)))).filter(Boolean) as ElyToken[];
  tokens.sort((a, b) => b.createdAt - a.createdAt);
  listCache = { at: Date.now(), tokens };
  return tokens;
}

export async function getToken(address: string) {
  if (!elysiumLive) throw Object.assign(new Error("LOCKEY on Elysium is not deployed yet."), { status: 503 });
  const token = getAddress(address);
  const curve = await client.readContract({ address: ELYSIUM_ADDRESSES.factory, abi: ELY_FACTORY_ABI, functionName: "getCurve", args: [token] });
  if (/^0x0+$/.test(curve)) throw Object.assign(new Error("This token was not launched on LOCKEY."), { status: 404 });
  return tokenView(token);
}

const BOUGHT = parseAbiItem("event TokenBought(address indexed token, address indexed buyer, uint256 quoteIn, uint256 tokensOut, uint256 creatorFee, uint256 protocolFee, uint256 newMarketCap, uint256 newPrice)");
const SOLD = parseAbiItem("event TokenSold(address indexed token, address indexed seller, uint256 tokensIn, uint256 quoteOut, uint256 creatorFee, uint256 protocolFee, uint256 newMarketCap, uint256 newPrice)");
const NATIVE_SELL = parseAbiItem("event NativeSell(address indexed token, address indexed seller, uint256 tokensIn, uint256 nativeOut, bool graduated)");

async function logsInChunks<T>(fetchRange: (from: bigint, to: bigint) => Promise<T[]>, from: bigint, to: bigint) {
  const out: T[] = [];
  for (let start = from; start <= to; start += LOG_SPAN) {
    const end = start + LOG_SPAN - 1n > to ? to : start + LOG_SPAN - 1n;
    out.push(...(await fetchRange(start, end)));
  }
  return out;
}

/** Curve trades (newest first). Sells through the native router are attributed to the real seller. */
export async function getTrades(address: string, limit = 100): Promise<ElyTrade[]> {
  const t = await getToken(address);
  const head = await client.getBlockNumber();
  const floor = ELYSIUM_ADDRESSES.deployBlock > 0n ? ELYSIUM_ADDRESSES.deployBlock : head - TRADE_LOOKBACK;
  const from = head - TRADE_LOOKBACK > floor ? head - TRADE_LOOKBACK : floor;
  const curve = t.curve as Address;
  const [buys, sells, routerSells] = await Promise.all([
    logsInChunks((a, b) => client.getLogs({ address: curve, event: BOUGHT, fromBlock: a, toBlock: b }), from, head),
    logsInChunks((a, b) => client.getLogs({ address: curve, event: SOLD, fromBlock: a, toBlock: b }), from, head),
    logsInChunks((a, b) => client.getLogs({ address: ELYSIUM_ADDRESSES.router, event: NATIVE_SELL, args: { token: t.token as Address }, fromBlock: a, toBlock: b }), from, head),
  ]);
  const realSeller = new Map(routerSells.map((l) => [l.transactionHash, l.args.seller as string]));
  const row = (l: Log, buy: boolean, who: string, hype: bigint, tokens: bigint, mc: bigint): ElyTrade => ({
    tx: l.transactionHash!, block: Number(l.blockNumber), buy, who,
    hype: Number(formatUnits(hype, 18)), tokens: Number(formatUnits(tokens, 18)), marketCap: Number(formatUnits(mc, 18)),
  });
  const trades = [
    ...buys.map((l) => row(l, true, l.args.buyer!, l.args.quoteIn!, l.args.tokensOut!, l.args.newMarketCap!)),
    ...sells.map((l) => row(l, false, realSeller.get(l.transactionHash!) || l.args.seller!, l.args.quoteOut!, l.args.tokensIn!, l.args.newMarketCap!)),
  ];
  return trades.sort((a, b) => b.block - a.block).slice(0, limit);
}

export async function creatorTokens(wallet: string) {
  if (!elysiumLive) return [];
  const w = getAddress(wallet);
  const mine = await client.readContract({ address: ELYSIUM_ADDRESSES.factory, abi: ELY_FACTORY_ABI, functionName: "getCreatorTokens", args: [w] });
  return Promise.all(mine.map(async (token) => {
    const [view, claimable] = await Promise.all([
      tokenView(token),
      client.readContract({ address: ELYSIUM_ADDRESSES.feeManager, abi: ELY_FEE_MANAGER_ABI, functionName: "claimableCreatorFees", args: [token, w] }),
    ]);
    return { ...view, claimable: Number(formatUnits(claimable, 18)), claimableWei: claimable.toString() };
  }));
}

export const imageUrl = (u: string) => ipfsHttp(u);

let hype = { at: 0, usd: 0 };
export async function hypeUsd() {
  if (Date.now() - hype.at < 60_000) return hype.usd;
  hype.at = Date.now();
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid&vs_currencies=usd", { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (j?.hyperliquid?.usd > 0) hype.usd = j.hyperliquid.usd;
  } catch { /* keep the last price */ }
  return hype.usd;
}
