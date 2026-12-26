// POST /api/ink/launch: asks Hookit to build the unsigned launch transaction, checks it, and hands it to the browser.
// No key is involved and nothing is sent from here. The user's wallet address is not passed on to Hookit.
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, fallback, http } from "viem";
import { HOOKIT_FACTORY, HOOKIT_FACTORY_ABI, inkChain, isDevFee, isHookitPreset } from "@/config/ink";
import { checkHookitTx } from "@/lib/launch/hookitTx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PREPARE = "https://www.hookit.fun/api/agents/prepare-launch";
const rpcs = [process.env.INK_RPC_URL, ...inkChain.rpcUrls.default.http].filter(Boolean) as string[];
const client = createPublicClient({ chain: inkChain, transport: fallback(rpcs.map((u) => http(u, { timeout: 10_000 }))) });

const clean = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const link = (u: unknown) => {
  try { const x = new URL(String(u ?? "").trim()); return x.protocol === "https:" ? x.href.slice(0, 200) : ""; } catch { return ""; }
};
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  const text = await req.text();
  if (text.length > 8000) return bad("Request too large.", 413);
  let b: Record<string, unknown>;
  try { b = JSON.parse(text || "{}") || {}; } catch { return bad("Bad JSON."); }

  const name = clean(b.name, 33), symbol = clean(b.symbol, 11), image = String(b.image ?? "").trim();
  if (name.length < 2 || name.length > 32) return bad("Name: 2 to 32 characters.");
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) return bad("Ticker: 2 to 10 letters or numbers.");
  if (!/^ipfs:\/\/[A-Za-z0-9]{40,80}$/.test(image) && !link(image)) return bad("Logo must be an ipfs:// or https:// image.");
  if (!isHookitPreset(b.preset)) return bad("Pick a Hookit preset.");
  const devFee = b.preset === "dev" ? b.devFee : undefined;
  if (b.preset === "dev" && !isDevFee(devFee)) return bad("Dev fee must be 2%, 3% or 4%.");
  const preset = b.preset === "dev" ? "clean" : b.preset; // Dev Fee = Hookit's clean preset plus a hook tax for the creator

  const body = {
    name, symbol, image, description: clean(b.description, 500), pair: "eth", preset, devBuyPct: 0,
    ...(isDevFee(devFee) && { hookTaxPct: devFee, modules: { hookToCreator: true, hookToCreatorPct: 100 } }),
    ...(link(b.website) && { website: link(b.website) }),
    ...(link(b.twitter) && { twitter: link(b.twitter) }),
    ...(link(b.telegram) && { telegram: link(b.telegram) }),
    ...(link(b.discord) && { discord: link(b.discord) }),
  };
  try {
    const [launchFee, r] = await Promise.all([
      client.readContract({ address: HOOKIT_FACTORY, abi: HOOKIT_FACTORY_ABI, functionName: "launchFee" }),
      fetch(PREPARE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) }),
    ]);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.ok) return bad(`Hookit refused this launch: ${clean(j?.error || `status ${r.status}`, 200)}`, 502);
    if (j.approve || j.fund || j.plan?.preset !== preset || j.plan?.payout?.kind !== "wallet") return bad("Hookit answered with a different launch than the one you asked for. Nothing was sent.", 502);
    checkHookitTx(j.tx, { name, symbol, launchFee, devFee: isDevFee(devFee) ? devFee : undefined });
    return NextResponse.json({
      tx: { to: j.tx.to, data: j.tx.data, value: j.tx.value, chainId: j.tx.chainId },
      launchFee: launchFee.toString(), settings: j.plan.settings ?? [],
    }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("[api/ink/launch]", (e as Error).message);
    const msg = (e as Error).message;
    return bad(msg.startsWith("Hookit returned") ? msg : "Could not reach Hookit or Ink right now. Nothing was sent. Try again in a minute.", 502);
  }
}
