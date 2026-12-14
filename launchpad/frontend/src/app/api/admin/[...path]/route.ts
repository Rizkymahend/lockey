// Admin API for the /admin page: read the current setup, save deploy progress, and write chosen settings
// (contract addresses, RPCs, Solana cluster/key) into .env.local. Guarded by LOCKEY_ADMIN_PASSWORD.
import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import { createHash, timingSafeEqual } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ENV_FILE = path.join(process.cwd(), ".env.local");
const DEPLOY_FILE = path.join(process.cwd(), "data", "ely-deploy.json");

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const URL_OK = (v: string) => /^https?:\/\/[^\s]+$/.test(v);
// only these keys can be written, each with its own format check ("" removes the line)
const WRITABLE: Record<string, (v: string) => boolean> = {
  NEXT_PUBLIC_ELY_FACTORY: (v) => ADDR.test(v),
  NEXT_PUBLIC_ELY_ROUTER: (v) => ADDR.test(v),
  NEXT_PUBLIC_ELY_FEE_MANAGER: (v) => ADDR.test(v),
  NEXT_PUBLIC_ELY_MIGRATION_MANAGER: (v) => ADDR.test(v),
  NEXT_PUBLIC_ELY_DEPLOY_BLOCK: (v) => /^\d{1,12}$/.test(v),
  NEXT_PUBLIC_ELY_RPC_URL: URL_OK,
  ELYSIUM_RPC_URL: URL_OK,
  SOLANA_CLUSTER: (v) => v === "devnet" || v === "mainnet",
  HELIUS_API_KEY: (v) => /^[A-Za-z0-9-]{20,80}$/.test(v),
  RPC_URL: URL_OK,
};

function isAdmin(req: NextRequest) {
  const want = (process.env.LOCKEY_ADMIN_PASSWORD || "").trim();
  if (want.length < 12) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(want), h(req.headers.get("x-lockey-admin") || ""));
}

async function writeEnv(updates: Record<string, string>) {
  const text = await fs.readFile(ENV_FILE, "utf8").catch(() => "");
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  for (const [key, value] of Object.entries(updates)) {
    const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (value === "") { if (idx >= 0) lines.splice(idx, 1); continue; }
    if (idx >= 0) lines[idx] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  await fs.copyFile(ENV_FILE, `${ENV_FILE}.bak`).catch(() => {});
  await fs.writeFile(ENV_FILE, lines.join(nl), "utf8");
}

const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { "Cache-Control": "no-store" } });

async function handle(req: NextRequest, [head]: string[]) {
  if (!isAdmin(req)) return json({ error: "Wrong admin password." }, 401);
  const e = process.env;

  if (head === "status" && req.method === "GET") {
    return json({
      elysium: {
        rpc: e.NEXT_PUBLIC_ELY_RPC_URL || "https://rpc.elysium.kinetiq.xyz",
        local: /127\.0\.0\.1|localhost/.test(e.NEXT_PUBLIC_ELY_RPC_URL || ""),
        factory: e.NEXT_PUBLIC_ELY_FACTORY || "", router: e.NEXT_PUBLIC_ELY_ROUTER || "",
        feeManager: e.NEXT_PUBLIC_ELY_FEE_MANAGER || "", migrationManager: e.NEXT_PUBLIC_ELY_MIGRATION_MANAGER || "",
        deployBlock: e.NEXT_PUBLIC_ELY_DEPLOY_BLOCK || "",
      },
      solana: { cluster: e.SOLANA_CLUSTER === "mainnet" ? "mainnet" : "devnet", hasHelius: Boolean(e.HELIUS_API_KEY), rpcOverride: e.RPC_URL || "" },
    });
  }
  if (head === "deploy-state") {
    if (req.method === "GET") return json(JSON.parse(await fs.readFile(DEPLOY_FILE, "utf8").catch(() => "null")));
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return json({ error: "Bad state." }, 400);
    await fs.mkdir(path.dirname(DEPLOY_FILE), { recursive: true });
    await fs.writeFile(DEPLOY_FILE, JSON.stringify(body, null, 2), "utf8");
    return json({ ok: true });
  }
  if (head === "env" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    const updates: Record<string, string> = {};
    for (const [k, raw] of Object.entries(body.updates || {})) {
      const v = String(raw ?? "").trim();
      if (!(k in WRITABLE)) return json({ error: `${k} can't be changed here.` }, 400);
      if (v !== "" && !WRITABLE[k](v)) return json({ error: `${k}: invalid value.` }, 400);
      updates[k] = v;
    }
    if (!Object.keys(updates).length) return json({ error: "Nothing to save." }, 400);
    await writeEnv(updates);
    return json({ ok: true, saved: Object.keys(updates), restart: true });
  }
  return json({ error: "Not found" }, 404);
}

async function wrap(req: NextRequest, ctx: { params: { path: string[] } }) {
  try { return await handle(req, ctx.params.path || []); }
  catch (err) { console.error("[api/admin]", (err as Error).message); return json({ error: "Admin action failed." }, 500); }
}
export const GET = wrap;
export const POST = wrap;
