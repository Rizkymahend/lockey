import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual, createHash } from "crypto";
import * as pools from "@/server/solana/pools.js";
import * as api from "@/server/solana/api.js";
import { settings, isHidden } from "@/server/solana/settings.js";
import { conn, isAddress, CLUSTER, CHAIN, solscan } from "@/server/solana/sol.js";
import { hasPinata } from "@/server/solana/ipfs.js";
import { PublicKey } from "@solana/web3.js";

// Every Solana endpoint lives in this one route so the indexer (pools.js) is a single instance.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Card = Record<string, any>;

const hits = new Map<string, number[]>();
function limited(ip: string, key: string, max: number, windowMs = 60_000) {
  const k = ip + "|" + key, now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(k, arr);
  return arr.length > max;
}

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (msg: string, status = 400) => json({ error: msg }, status);

const pub = (c: Card) => ({
  mint: c.mint, pool: c.pool, name: c.name, symbol: c.symbol, image: c.image, x: c.x, tg: c.tg, web: c.web,
  creator: c.creator, feeBps: c.feeBps, created: c.created, price: c.price, mcapSol: c.mcapSol, progress: c.progress,
  graduated: c.graduated, migrated: c.migrated, volSol: c.volSol, lastTrade: c.lastTrade, reserveSol: c.reserveSol,
});

function board(q: string) {
  const all: Card[] = pools.allCards();
  let list = all.filter((c) => !isHidden(c.mint) && c.symbol);
  if (q) {
    const s = q.toLowerCase();
    list = list.filter((c) => c.mint === q || c.name.toLowerCase().includes(s) || c.symbol.toLowerCase().includes(s));
  }
  return {
    solUsd: pools.solPrice(),
    stats: { coins: all.length, graduated: all.filter((c) => c.graduated).length, volSol: all.reduce((s, c) => s + c.volSol, 0) },
    coins: list.sort((a, b) => b.created - a.created).slice(0, 120).map(pub),
  };
}

// Admin: LOCKEY_ADMIN_PASSWORD in .env.local, sent as the X-Lockey-Admin header.
function isAdmin(req: NextRequest) {
  const want = (process.env.LOCKEY_ADMIN_PASSWORD || "").trim();
  const got = req.headers.get("x-lockey-admin") || "";
  if (want.length < 12) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(want), h(got));
}

async function body(req: NextRequest, max = 8000): Promise<Record<string, any>> {
  const text = await req.text();
  if (text.length > max) throw Object.assign(new Error("Request too large."), { status: 413 });
  try { return JSON.parse(text || "{}"); } catch { return {}; }
}

async function handle(req: NextRequest, path: string[]) {
  pools.start();
  // fresh process (or dev reload): answer only once the first pool scan finished, never with an empty board
  if (!pools.status().lastRefresh) await pools.refresh();
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (limited(ip, "api", 300)) return fail("Slow down a little.", 429);
  const [head, arg, sub] = path;
  const q = req.nextUrl.searchParams;
  const post = req.method === "POST";

  if (head === "config" && !post) {
    const cfg = pools.poolConfig();
    return json({
      ...api.publicConfig(), chain: CHAIN, cluster: CLUSTER, solUsd: pools.solPrice(), uploads: hasPinata(),
      graduateSol: cfg ? Number(cfg.migrationQuoteThreshold.toString()) / 1e9 : 0,
    });
  }
  if (head === "board" && !post) return json(board(q.get("q") || ""));

  if (head === "launch" && post) {
    if (limited(ip, "launch", 10, 600_000)) return fail("Too many launches. Wait a few minutes.", 429);
    return json(await api.prepareLaunch(await body(req)));
  }

  if (head === "balance" && !post) {
    if (!isAddress(arg)) return fail("Bad wallet.");
    return json({ sol: (await conn.getBalance(new PublicKey(arg))) / 1e9 });
  }

  if (head === "creator" && !post) {
    if (limited(ip, "creator", 30)) return fail("Slow down a little.", 429);
    return json({ coins: await api.creatorCoins(arg) });
  }
  if (head === "creator-claim" && post) {
    if (limited(ip, "claim", 20)) return fail("Slow down a little.", 429);
    const b = await body(req, 4000);
    return json({ txs: await api.prepareCreatorClaims(b.wallet, b.pools) });
  }

  if (head === "tx" && !post) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(arg || "")) return fail("Bad signature.");
    const st = (await conn.getSignatureStatuses([arg], { searchTransactionHistory: false })).value[0];
    return json({ status: st?.confirmationStatus || "pending", err: st?.err ? JSON.stringify(st.err) : null });
  }

  if (head === "coin" && !post) {
    const mint = arg || "";
    const c: Card | null = isAddress(mint) ? pools.card(mint) : null;
    if (!c || isHidden(mint)) return fail("This coin was not launched on LOCKEY.", 404);
    if (sub === "holders") return json(await pools.holders(mint));
    if (sub === "balance") {
      const w = q.get("wallet") || "";
      if (!isAddress(w)) return fail("Bad wallet.");
      const owner = new PublicKey(w);
      const [lamports, accs] = await Promise.all([
        conn.getBalance(owner),
        conn.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(mint) }),
      ]);
      const tokens = accs.value.reduce((a: number, x: any) => a + Number(x.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
      return json({ sol: lamports / 1e9, tokens });
    }
    if (sub === "quote") {
      if (limited(ip, "quote", 60)) return fail("Too many quotes. Wait a moment.", 429);
      return json(await api.quote(mint, Object.fromEntries(q)));
    }
    pools.backfill(mint);
    return json({
      ...pub(c), desc: c.desc, trades: pools.tradesOf(mint, 150), solscan: solscan("token", mint),
      meteora: `https://www.meteora.ag/dbc/${c.pool}`, jupiter: `https://jup.ag/swap/SOL-${mint}`,
    });
  }

  if (head === "admin") {
    if (!isAdmin(req)) return fail("Wrong admin password.", 401);
    if (arg === "status" && !post) {
      const all: Card[] = pools.allCards();
      return json({
        ...pools.status(), configs: settings.data.configs, pending: settings.data.pendingConfig, site: settings.data.site,
        unclaimed: all.reduce((s, c) => s + (c.unclaimedPartner || 0), 0),
      });
    }
    const b = post ? await body(req, 4000) : {};
    if (arg === "config" && post) return json(await api.prepareConfig(b.wallet, Number(b.tier)));
    if (arg === "adopt" && post) {
      const cfg = await api.adoptConfig(String(b.address || ""));
      await pools.refresh();
      return json(cfg);
    }
    if (arg === "claim" && post) {
      const list = pools.allCards().filter((c: Card) => c.unclaimedPartner > 0).map((c: Card) => c.pool);
      if (!list.length) return fail("Nothing to claim yet.");
      return json({ txs: await api.prepareClaims(b.wallet, list.slice(0, 20)) });
    }
    if (arg === "launching" && post) {
      settings.data.site.launching = Boolean(b.on);
      settings.flushNow();
      return json({ launching: settings.data.site.launching });
    }
  }
  return fail("Not found", 404);
}

async function wrap(req: NextRequest, ctx: { params: { path: string[] } }) {
  try {
    return await handle(req, ctx.params.path || []);
  } catch (e: any) {
    if (!e?.status) console.error("[api/sol]", ctx.params.path?.join("/"), e?.message);
    return fail(e?.status ? e.message : "Something went wrong. Try again.", e?.status || 500);
  }
}

export const GET = wrap;
export const POST = wrap;
