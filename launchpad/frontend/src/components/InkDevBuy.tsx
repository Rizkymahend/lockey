"use client";
// First buy on Hookit (Ink), typed in ETH or in dollars. What is shown in ETH here is exactly what the launch sends.
import { formatUnits, parseUnits } from "viem";
import { Coins } from "lucide-react";
import type { BuyUnit } from "@/lib/launch/hookitDevBuy";

const GAS_RESERVE = parseUnits("0.0002", 18); // Ink launches cost about 3M gas; this leaves plenty

type Props = {
  value: string; unit: BuyUnit; wei: bigint | null; cap: bigint; openingMcap?: bigint; error: string | null; toUsd: (wei: bigint) => string;
  balance?: bigint; launchFee: bigint; ethUsdX18?: bigint; onValue: (v: string) => void; onUnit: (u: BuyUnit) => void;
};

/** Rounded down, so a converted amount never lands above a limit. */
function show(wei: bigint, unit: BuyUnit, ethUsdX18?: bigint) {
  const digits = unit === "ETH" ? 6 : 2;
  const amount = unit === "ETH" ? wei : (wei * (ethUsdX18 ?? 0n)) / 10n ** 18n;
  const step = 10n ** BigInt(18 - digits);
  return formatUnits((amount / step) * step, 18);
}

export function InkDevBuy({ value, unit, wei, cap, openingMcap, error, toUsd, balance, launchFee, ethUsdX18, onValue, onUnit }: Props) {
  const spare = balance === undefined ? cap : balance - launchFee - GAS_RESERVE;
  const max = spare < cap ? spare : cap;
  const pct = wei && openingMcap ? (Number((wei * 1_000_000n) / openingMcap) / 10_000).toFixed(2) : null;
  const switchTo = (next: BuyUnit) => {
    if (next === unit) return;
    if (wei && ethUsdX18) onValue(show(wei, next, ethUsdX18));
    else if (value.trim() !== "") onValue("");
    onUnit(next);
  };
  return (
    <div className="pt-4 border-t border-zinc-800 space-y-3">
      <div className="flex items-center justify-between">
        <label htmlFor="ink-dev-buy" className="text-base font-hand font-bold text-slate-200 flex items-center space-x-1.5">
          <Coins className="w-4 h-4 text-yellow-300" />
          <span>Initial Dev Buy (Optional)</span>
        </label>
        <span className="text-xs text-slate-400 font-mono">Balance: {balance === undefined ? "0.00" : Number(formatUnits(balance, 18)).toFixed(4)} ETH</span>
      </div>
      <p className="text-xs font-hand text-slate-400 leading-relaxed">Buys your own coin inside the launch transaction, without the snipe tax. Everybody can see it on chain.</p>
      <div className="flex gap-2">
        <div role="group" aria-label="Dev buy currency" className="flex shrink-0 rounded-sketch overflow-hidden border border-zinc-700">
          {(["ETH", "USD"] as const).map((u) => (
            <button key={u} type="button" aria-pressed={unit === u} onClick={() => switchTo(u)}
              className={`px-4 text-sm font-mono font-bold ${unit === u ? "bg-yellow-400 text-black" : "bg-[#121318] text-zinc-300 hover:text-white"}`}>
              {u === "USD" ? "$" : "ETH"}
            </button>
          ))}
        </div>
        <div className="relative flex-1">
          <input id="ink-dev-buy" type="text" inputMode="decimal" autoComplete="off" placeholder={unit === "ETH" ? "0.0" : "0.00"} value={value}
            onChange={(e) => onValue(e.target.value)} aria-invalid={Boolean(error)} aria-describedby="ink-dev-buy-note"
            className="w-full px-4 py-2.5 sketch-inset text-sm text-white font-mono placeholder:text-slate-500 focus:outline-none" />
          <button type="button" disabled={max <= 0n} onClick={() => onValue(show(max, unit, ethUsdX18))}
            className="absolute right-3 top-2 px-3 py-0.5 text-xs font-hand font-bold sketch-btn-secondary text-sky-300 disabled:opacity-40">MAX</button>
        </div>
      </div>
      <p id="ink-dev-buy-note" role="status" className={`text-xs font-mono ${error ? "text-rose-300" : "text-slate-400"}`}>
        {error ?? (wei ? `= ${Number(formatUnits(wei, 18)).toFixed(6)} ETH (${toUsd(wei)}), a little under ${pct}% of the supply after fees`
          : cap > 0n ? `At most ${Number(formatUnits(cap, 18)).toFixed(5)} ETH (${toUsd(cap)}), Hookit's limit for this preset` : "Reading Hookit's limit…")}
      </p>
    </div>
  );
}
