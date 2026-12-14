// Same-origin JSON-RPC proxy for Elysium reads (keeps the browser on one origin, like /api/rpc for Robinhood Chain).
// ELYSIUM_RPC_URL can point at Alchemy for production or at a local anvil fork while testing. Read-only methods only.
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPSTREAM = () => process.env.ELYSIUM_RPC_URL || process.env.NEXT_PUBLIC_ELY_RPC_URL || "https://rpc.elysium.kinetiq.xyz";
const READ = new Set([
  "eth_chainId", "net_version", "eth_blockNumber", "eth_call", "eth_estimateGas", "eth_gasPrice", "eth_maxPriorityFeePerGas",
  "eth_feeHistory", "eth_getBalance", "eth_getCode", "eth_getStorageAt", "eth_getTransactionCount", "eth_getLogs",
  "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getTransactionByHash", "eth_getTransactionReceipt", "web3_clientVersion",
]);

export async function POST(req: NextRequest) {
  const body = await req.text();
  if (body.length > 250_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
  let calls: { method?: string }[];
  try { const j = JSON.parse(body); calls = Array.isArray(j) ? j : [j]; } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }
  if (!calls.length || calls.length > 50 || calls.some((c) => !READ.has(String(c?.method)))) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message: "method not allowed on this proxy" } }, { status: 403 });
  }
  try {
    const r = await fetch(UPSTREAM(), { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(20_000) });
    return new NextResponse(await r.text(), { status: r.status < 500 ? 200 : 502, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: `Elysium unreachable: ${(e as Error).message}` } }, { status: 502 });
  }
}
