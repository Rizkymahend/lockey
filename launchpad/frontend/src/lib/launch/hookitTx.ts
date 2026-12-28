// Checks the unsigned launch transaction that Hookit's API returns. The wallet only sees a blob of data, so everything
// that can be decoded is compared with what the user typed before anything is signed. Hookit is always asked for a launch
// without a dev buy; LOCKEY adds the user's own amount afterwards (hookitDevBuy.ts).
import { decodeAbiParameters, decodeFunctionData, getAddress, isAddress, isHex, parseAbiParameters, parseUnits, zeroAddress, type Hex } from "viem";
import { HOOKIT_FACTORY, HOOKIT_FACTORY_ABI, HOOKIT_MAX_LAUNCH_FEE, inkChain } from "@/config/ink";

export type HookitTx = { to: string; data: string; value: string; chainId: number };
export type CheckedTx = { to: `0x${string}`; data: Hex; value: bigint };

const SUPPLY = parseUnits("1000000000", 18);
// Layout of the first config word: hookit.fun/docs, "Bitmask layout"
const bits = (word: bigint, from: number, count: number) => Number((word >> BigInt(from)) & ((1n << BigInt(count)) - 1n));
const OTHER_FEE_USES = [1, 5, 6, 111, 112, 145, 162]; // floor, dynamic fees, vesting, burn, deepen LPs, airdrop, creator share to hook

const HOOK_CONFIG = parseAbiParameters(["(uint256 version, uint256 bitmask, uint256 vestPacked, Plugin[] plugins)", "struct Plugin { uint256 moduleId; uint256 potBps; bytes initData; }"]);

/** True when the hook tax is exactly `percent` and all of it is paid to the creator: no vesting, no plugin taking a cut. */
export function paysDevFee(hookConfig: Hex, percent: number): boolean {
  const [{ version, bitmask, vestPacked, plugins }] = decodeAbiParameters(HOOK_CONFIG, hookConfig);
  if (version !== 1n || vestPacked !== 0n || plugins.some((p) => p.potBps !== 0n)) return false;
  return bits(bitmask, 7, 16) === percent * 100 && bits(bitmask, 4, 1) === 1 && bits(bitmask, 55, 16) === 10_000 && OTHER_FEE_USES.every((b) => bits(bitmask, b, 1) === 0);
}

const fail = (why: string): never => { throw new Error(`Hookit returned a transaction that does not match your form (${why}). Nothing was sent.`); };

export function checkHookitTx(tx: HookitTx, want: { name: string; symbol: string; launchFee: bigint; devFee?: number }): CheckedTx {
  if (!tx || tx.chainId !== inkChain.id) fail("wrong network");
  if (!isAddress(tx.to) || getAddress(tx.to) !== getAddress(HOOKIT_FACTORY)) fail("unknown contract");
  if (!isHex(tx.data) || !/^\d{1,30}$/.test(tx.value)) fail("bad data");
  const value = BigInt(tx.value);
  if (value !== want.launchFee || value > HOOKIT_MAX_LAUNCH_FEE) fail("unexpected amount");

  let p;
  try {
    const call = decodeFunctionData({ abi: HOOKIT_FACTORY_ABI, data: tx.data as Hex });
    if (call.functionName !== "launch") throw new Error("not a launch");
    p = call.args[0];
  } catch {
    return fail("unreadable call");
  }
  if (p.name !== want.name || p.symbol !== want.symbol) fail("name or ticker differs");
  if (p.totalSupply !== SUPPLY) fail("supply is not 1,000,000,000");
  if (p.markets.length !== 1 || p.markets[0].quote !== zeroAddress || p.markets[0].bps !== 10000) fail("not a single ETH pair");
  if (p.devBuyQuoteIn !== 0n || p.minDevBuyTokensOut !== 0n) fail("it contains a dev buy");
  if (!/^ipfs:\/\/[A-Za-z0-9]{40,80}$/.test(p.metadataURI)) fail("no token info");
  if (want.devFee !== undefined && !paysDevFee(p.hookConfig, want.devFee)) fail("the dev fee differs");
  return { to: HOOKIT_FACTORY, data: tx.data as Hex, value };
}
