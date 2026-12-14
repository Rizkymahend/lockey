// Montra (the main launchpad on Elysium): reads the factory's launch menu from chain in one multicall, cached in
// memory and on disk, because the public Elysium RPC rate-limits bursts. Addresses come from Montra's registry,
// as its docs require. If the chain can't be read, the last saved menu (or the verified fallback) is served.
import fs from "fs";
import path from "path";
import { createPublicClient, http, stringToHex, zeroAddress, type Address } from "viem";
import { elysiumChain } from "@/config/chain";
import registryAbi from "@/config/montra-registry-abi.json";
import factoryAbi from "@/config/montra-factory-abi.json";
import { MONTRA_FALLBACK_ROWS, type MontraRow } from "@/config/montra-menu";

export type { MontraRow };
export const MONTRA_REGISTRY = "0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7" as Address;
const MONTRA_FACTORY_FALLBACK = "0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15" as Address;
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
const RPC = process.env.ELYSIUM_RPC_URL || process.env.NEXT_PUBLIC_ELY_RPC_URL || "https://rpc.elysium.kinetiq.xyz";
const client = createPublicClient({ chain: elysiumChain, transport: http(RPC, { retryCount: 3, retryDelay: 1000 }) });
const CACHE_MS = 10 * 60_000;
const DISK = path.join(process.cwd(), "data", "montra-menu.json");

type Menu = { factory: Address; launchFee: string; launchEnabled: boolean; rows: MontraRow[]; at: number; live: boolean };

const fallbackMenu = (): Menu => ({ factory: MONTRA_FACTORY_FALLBACK, launchFee: "0", launchEnabled: true, rows: MONTRA_FALLBACK_ROWS, at: 0, live: false });
let menu: Menu | null = (() => {
  try { return JSON.parse(fs.readFileSync(DISK, "utf8")) as Menu; } catch { return null; }
})();
let loading: Promise<Menu> | null = null;

async function load(): Promise<Menu> {
  const factory = (await client.readContract({
    address: MONTRA_REGISTRY, abi: registryAbi, functionName: "get", args: [stringToHex("factory", { size: 32 })],
  })) as Address;
  const [count, launchFee, launchEnabled] = (await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: false,
    contracts: [
      { address: factory, abi: factoryAbi, functionName: "configCount" },
      { address: factory, abi: factoryAbi, functionName: "launchFee" },
      { address: factory, abi: factoryAbi, functionName: "launchEnabled" },
    ] as never,
  })) as [bigint, bigint, boolean];
  // every row in one call
  const configs = (await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: false,
    contracts: Array.from({ length: Number(count) }, (_, i) => ({ address: factory, abi: factoryAbi, functionName: "getConfig", args: [BigInt(i)] })) as never,
  })) as any[];
  const rows: MontraRow[] = [];
  configs.forEach((c, i) => {
    // only native-HYPE rows that are open for launches
    if (!c.enabled || c.quote !== zeroAddress) return;
    const total = Number(c.totalFeePips), proto = Number(c.protocolFeePips), lp = Number(c.lpFeePips);
    rows.push({
      id: i,
      feePct: total / 1e4,
      creatorPct: (total - proto) / 1e4,
      creatorPctLater: (total - proto - lp) / 1e4,
      antiSnipeSec: Number(c.earlyBuyFeeStartPips) > total ? Number(c.earlyBuyFeeWindow) : 0,
    });
  });
  const fresh: Menu = { factory, launchFee: launchFee.toString(), launchEnabled, rows, at: Date.now(), live: true };
  try {
    fs.mkdirSync(path.dirname(DISK), { recursive: true });
    fs.writeFileSync(DISK, JSON.stringify(fresh));
  } catch { /* the in-memory copy still works */ }
  return fresh;
}

function refresh() {
  loading ||= load().then((m) => (menu = m)).finally(() => { loading = null; });
  return loading;
}

/** The menu for the form: never waits on a slow RPC when a saved menu exists. */
export async function montraMenu(): Promise<Menu> {
  if (menu && Date.now() - menu.at < CACHE_MS) return menu;
  if (menu) {
    refresh().catch(() => {}); // stale: answer now, update in the background
    return menu;
  }
  try {
    return await refresh();
  } catch (e) {
    console.error("[montra] menu read failed, using the verified fallback:", (e as Error).message);
    return fallbackMenu();
  }
}

/** For the launch itself: the freshest menu we can get (re-read when older than a minute). */
export async function montraMenuForLaunch(): Promise<Menu> {
  if (menu && Date.now() - menu.at < 60_000) return menu;
  try { return await refresh(); } catch { return menu || fallbackMenu(); }
}
