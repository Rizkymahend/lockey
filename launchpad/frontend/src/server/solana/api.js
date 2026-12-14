// Transactions the browser wallet signs: launch a coin, buy/sell on the curve, (admin) create config, claim fees.
import BN from "bn.js";
import { Keypair, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import { SwapMode, getCurrentPoint, deriveDbcPoolAddress, validateConfigParameters } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { dbc, conn, forWallet, pk, isAddress, CLUSTER } from "./sol.js";
import { pinJson, publicUrl, cidOf } from "./ipfs.js";
import { settings, configOf, liveTiers, feeWallet } from "./settings.js";
import { curveParams, feeSplit, TIERS, tierOf, tierCurve } from "./curve.js";
import { card, allCards, poolConfig, rememberPool } from "./pools.js";

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const need = (cond, msg) => { if (!cond) throw bad(msg); };
const SITE = () => process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || "https://lockey.site";

// ---------- launch ----------
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const link = (u, host) => {
  const s = String(u || "").trim();
  if (!s) return "";
  try { const x = new URL(s); if (x.protocol !== "https:") return ""; if (host && !host.test(x.hostname)) return ""; return x.href.slice(0, 200); } catch { return ""; }
};

export async function prepareLaunch(b) {
  need(liveTiers().length, "Launching opens soon: the platform is not set up yet.");
  const tier = Number(b.feeBps || 100);
  need(tierOf(tier) && configOf(tier)?.address, "Pick a trading fee: 1%, 1.5% or 2%.");
  const config = configOf(tier).address;
  need(settings.data.site.launching, "Launching is paused right now.");
  const name = clean(b.name, 32), symbol = clean(b.symbol, 10).replace(/^\$/, "").toUpperCase(), desc = clean(b.description, 500);
  need(name.length >= 2, "Name: 2 to 32 characters.");
  need(/^[A-Z0-9]{2,10}$/.test(symbol), "Ticker: 2 to 10 letters or numbers.");
  need(isAddress(b.creator), "Connect your wallet first.");
  const image = cidOf(b.image);
  need(image, "Add an image for your coin.");
  const devBuy = Number(b.devBuySol || 0);
  need(devBuy >= 0 && devBuy <= 50, "Dev buy: 0 to 50 SOL.");
  const x = link(b.twitter, /(^|\.)(x|twitter)\.com$/i), tg = link(b.telegram, /(^|\.)(t\.me|telegram\.me)$/i), web = link(b.website);

  const creator = pk(b.creator);
  const bal = await conn.getBalance(creator);
  need(bal / LAMPORTS_PER_SOL >= devBuy + 0.03, `Not enough SOL: you need about ${(devBuy + 0.03).toFixed(3)} SOL (dev buy + network rent).`);

  const metadata = { name, symbol, description: desc, image: publicUrl(image), showName: true, createdOn: SITE(), ...(x && { twitter: x }), ...(tg && { telegram: tg }), ...(web && { website: web }) };
  const metaCid = await pinJson(metadata, `${symbol}-metadata`);

  const mint = Keypair.generate();
  const createPoolParam = { baseMint: mint.publicKey, config: pk(config), name, symbol, uri: publicUrl(metaCid), payer: creator, poolCreator: creator };
  const tx = devBuy > 0
    ? await dbc.creator.createPoolWithFirstBuy({ createPoolParam, firstBuyParam: { buyer: creator, buyAmount: new BN(Math.round(devBuy * LAMPORTS_PER_SOL)), minimumAmountOut: new BN(1), referralTokenAccount: null } })
    : await dbc.creator.createPool(createPoolParam);
  const out = await forWallet(tx, creator, [mint]);
  const pool = deriveDbcPoolAddress(NATIVE_MINT, mint.publicKey, pk(config)).toBase58();
  rememberPool(pool, config); // shows up on the next refresh even when the RPC refuses getProgramAccounts
  return { ...out, mint: mint.publicKey.toBase58(), pool, metadata: publicUrl(metaCid) };
}

// ---------- buy / sell on the curve ----------
export async function quote(mint, q) {
  const c = card(mint);
  if (!c) throw bad("Unknown coin.", 404);
  if (c.migrated || c.graduated) throw bad("This coin graduated. Trade it on Meteora or Jupiter.");
  const buy = q.side !== "sell";
  const amount = Number(q.amount);
  need(amount > 0 && Number.isFinite(amount), "Enter an amount.");
  const slip = Math.min(5000, Math.max(10, Math.round(Number(q.slippage || 10) * 100)));
  const amountIn = buy ? new BN(Math.round(amount * LAMPORTS_PER_SOL)) : new BN(Math.round(amount * 1e6).toString());
  const virtualPool = await dbc.state.getPool(c.pool);
  const config = poolConfig(c.config) || await dbc.state.getPoolConfig(virtualPool.poolState.config);
  const currentPoint = await getCurrentPoint(conn, config.activationType);
  const r = dbc.pool.swapQuote2({ virtualPool, config, swapBaseForQuote: !buy, amountIn, slippageBps: slip, hasReferral: false, currentPoint, swapMode: SwapMode.ExactIn });
  const outRaw = r.outputAmount ?? r.amountOut ?? r.excludedTransferFeeAmountOut;
  const out = buy ? Number(outRaw.toString()) / 1e6 : Number(outRaw.toString()) / 1e9;
  const min = buy ? Number(r.minimumAmountOut.toString()) / 1e6 : Number(r.minimumAmountOut.toString()) / 1e9;
  const res = { side: buy ? "buy" : "sell", amount, out, min, slippage: slip / 100 };
  if (q.wallet && isAddress(q.wallet)) {
    const tx = await dbc.pool.swap2({ owner: pk(q.wallet), pool: pk(c.pool), swapBaseForQuote: !buy, referralTokenAccount: null, swapMode: SwapMode.ExactIn, amountIn, minimumAmountOut: r.minimumAmountOut });
    Object.assign(res, await forWallet(tx, q.wallet));
  }
  return res;
}

// ---------- creators: see and collect your trading fees ----------
const U64_MAX = new BN("18446744073709551615");
export async function creatorCoins(wallet) {
  need(isAddress(wallet), "Connect your wallet.");
  const mine = allCards().filter((c) => c.creator === wallet);
  // fresh on-chain numbers (the board refresh can be 15 s old, e.g. right after a claim)
  const fresh = await Promise.all(mine.map((c) => dbc.state.getPool(c.pool).catch(() => null)));
  return mine.map((c, i) => {
    const s = fresh[i]?.poolState;
    return {
      mint: c.mint, pool: c.pool, name: c.name, symbol: c.symbol, image: c.image, created: c.created, feeBps: c.feeBps,
      mcapSol: c.mcapSol, volSol: c.volSol, progress: c.progress, graduated: c.graduated,
      unclaimed: s ? Number(s.creatorQuoteFee.toString()) / LAMPORTS_PER_SOL : c.unclaimedCreator,
    };
  }).sort((a, b) => b.unclaimed - a.unclaimed || b.created - a.created);
}

export async function prepareCreatorClaims(wallet, pools) {
  need(isAddress(wallet), "Connect your wallet.");
  need(Array.isArray(pools) && pools.length && pools.length <= 20, "Pick the coins to collect from.");
  const mine = new Set(allCards().filter((c) => c.creator === wallet).map((c) => c.pool));
  need(pools.every((p) => mine.has(p)), "You can only collect fees from coins you created.");
  const out = [];
  for (let i = 0; i < pools.length; i += 2) {
    const ixs = [];
    for (const pool of pools.slice(i, i + 2)) {
      const t = await dbc.creator.claimCreatorTradingFee({ pool: pk(pool), creator: pk(wallet), payer: pk(wallet), maxBaseAmount: new BN(0), maxQuoteAmount: U64_MAX, receiver: pk(wallet) });
      ixs.push(...t.instructions);
    }
    out.push((await forWallet({ instructions: ixs }, wallet)).tx);
  }
  return out;
}

// ---------- admin: platform config ----------
export async function prepareConfig(wallet, tierBps) {
  need(isAddress(wallet), "Connect the wallet that will receive the platform fees.");
  need(tierOf(tierBps), "Unknown fee tier.");
  need(!configOf(tierBps)?.address, "This fee tier already has a config.");
  need(!feeWallet() || feeWallet() === wallet, `Use the same fee wallet as the other tiers (${feeWallet()}).`);
  const curve = tierCurve(settings.data.curve, tierBps);
  const params = curveParams(curve);
  const config = Keypair.generate();
  const w = pk(wallet);
  validateConfigParameters({ ...params, leftoverReceiver: w }, { feeClaimer: w });
  const tx = await dbc.partner.createConfig2({ payer: w, config: config.publicKey, feeClaimer: w, leftoverReceiver: w, quoteMint: NATIVE_MINT, ...params });
  settings.data.pendingConfig = { tier: Number(tierBps), address: config.publicKey.toBase58(), feeWallet: wallet, curve, at: Math.floor(Date.now() / 1000) };
  settings.flushNow();
  return { ...(await forWallet(tx, w, [config])), address: config.publicKey.toBase58() };
}

export async function adoptConfig(address) {
  const p = settings.data.pendingConfig;
  need(p && p.address === address, "No config is waiting for this address.");
  const onChain = await dbc.state.getPoolConfig(address).catch(() => null);
  need(onChain, "The config is not on-chain yet. Wait for the transaction, then try again.");
  need(onChain.feeClaimer.toBase58() === p.feeWallet, "Fee wallet does not match.");
  settings.data.configs[String(p.tier)] = { address, feeWallet: p.feeWallet, curve: p.curve, at: p.at };
  settings.data.pendingConfig = null;
  settings.flushNow();
  return settings.data.configs[String(p.tier)];
}

// ---------- admin: claim platform fees (two pools per transaction) ----------
export async function prepareClaims(wallet, pools) {
  need(isAddress(wallet), "Connect the fee wallet.");
  need(wallet === feeWallet(), "Only the fee wallet can claim.");
  const out = [];
  for (let i = 0; i < pools.length; i += 2) {
    const ixs = [];
    for (const pool of pools.slice(i, i + 2)) {
      const t = await dbc.partner.claimPartnerTradingFee({ pool: pk(pool), feeClaimer: pk(wallet), payer: pk(wallet), maxBaseAmount: new BN(0), maxQuoteAmount: new BN("18446744073709551615"), receiver: pk(wallet) });
      ixs.push(...t.instructions);
    }
    out.push((await forWallet({ instructions: ixs }, wallet)).tx);
  }
  return out;
}

export function publicConfig() {
  const live = liveTiers();
  const tiers = TIERS.map((t) => ({ feeBps: t.feeBps, ...feeSplit(tierCurve(settings.data.curve, t.feeBps)), live: live.includes(t.feeBps) }));
  const def = tiers.find((t) => t.live) || tiers[0];
  return { cluster: CLUSTER, live: live.length > 0 && settings.data.site.launching, tiers, fee: def, curve: tierCurve(settings.data.curve, def.feeBps), site: settings.data.site };
}
