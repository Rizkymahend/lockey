// The first buy on Hookit (Ink). Hookit's API only takes a percent of supply, so LOCKEY asks for a launch without a buy, checks it,
// and then writes the exact ETH amount the user saw into the same factory call. The factory runs the buy inside the launch.
import { decodeFunctionData, encodeFunctionData, parseUnits } from "viem";
import { HOOKIT_FACTORY_ABI, type HookitPreset } from "@/config/ink";
import type { CheckedTx } from "@/lib/launch/hookitTx";

export type BuyUnit = "ETH" | "USD";
const ONE = 10n ** 18n;
const DUST = 10n ** 10n; // dollar amounts become ETH with 8 decimals
const MAX_BPS = 250n; // the factory's own limit: 2.5% of the opening market cap
const MAX_BPS_COMMUNITY = 100n; // this preset also stops any swap above 1% of supply
const MIN_OUT_PCT = 85n; // fees (up to 5%) and the price move take less than 10%; below 85% something is wrong and the launch reverts

/** Typed amount → wei. null = not a usable number. `ethUsdX18` is the factory's own ETH price. */
export function devBuyWei(typed: string, unit: BuyUnit, ethUsdX18: bigint | undefined): bigint | null {
  const s = typed.trim().replace(",", ".");
  if (s === "") return 0n;
  if (!/^(\d{1,9}(\.\d{0,18})?|\.\d{1,18})$/.test(s)) return null;
  const amount = parseUnits(s, 18);
  if (unit === "ETH") return amount;
  return ethUsdX18 && ethUsdX18 > 0n ? ((amount * ONE) / ethUsdX18 / DUST) * DUST : null;
}

export const devBuyCap = (openingMcapWei: bigint, preset: HookitPreset): bigint =>
  (openingMcapWei * (preset === "community" ? MAX_BPS_COMMUNITY : MAX_BPS)) / 10_000n;

/** Adds the buy to a launch that checkHookitTx already accepted. Nothing else in the call changes. */
export function withDevBuy(tx: CheckedTx, buy: bigint, openingMcapWei: bigint, preset: HookitPreset): CheckedTx {
  if (buy === 0n) return tx;
  if (buy < 0n || openingMcapWei <= 0n) throw new Error("The dev buy could not be calculated. Nothing was sent.");
  if (buy > devBuyCap(openingMcapWei, preset)) throw new Error("The dev buy is above Hookit's limit for this preset. Lower it and try again. Nothing was sent.");
  const call = decodeFunctionData({ abi: HOOKIT_FACTORY_ABI, data: tx.data });
  if (call.functionName !== "launch") throw new Error("Unexpected launch data. Nothing was sent.");
  const params = call.args[0];
  const minOut = (params.totalSupply * buy * MIN_OUT_PCT) / (openingMcapWei * 100n);
  return {
    to: tx.to,
    data: encodeFunctionData({ abi: HOOKIT_FACTORY_ABI, functionName: "launch", args: [{ ...params, devBuyQuoteIn: buy, minDevBuyTokensOut: minOut }] }),
    value: tx.value + buy,
  };
}
