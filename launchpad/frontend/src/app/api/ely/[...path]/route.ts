import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { listTokens, getToken, getTrades, creatorTokens, isLive, hypeUsd } from "@/server/elysium";

// Read API for LOCKEY on Elysium: /api/ely/tokens, /api/ely/token/:address, /api/ely/creator/:wallet
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(_req: NextRequest, ctx: { params: { path: string[] } }) {
  const [head, arg] = ctx.params.path || [];
  try {
    if (head === "tokens") return json({ live: isLive(), hypeUsd: await hypeUsd(), tokens: await listTokens() });
    if (head === "token" && arg) {
      if (!isAddress(arg)) return json({ error: "Bad token address." }, 400);
      const [token, trades] = await Promise.all([getToken(arg), getTrades(arg).catch(() => [])]);
      return json({ token, trades, hypeUsd: await hypeUsd() });
    }
    if (head === "creator" && arg) {
      if (!isAddress(arg)) return json({ error: "Bad wallet." }, 400);
      return json({ tokens: await creatorTokens(arg) });
    }
    return json({ error: "Not found" }, 404);
  } catch (e: any) {
    if (!e?.status) console.error("[api/ely]", head, e?.shortMessage || e?.message);
    return json({ error: e?.status ? e.message : "Could not read Elysium right now." }, e?.status || 502);
  }
}
