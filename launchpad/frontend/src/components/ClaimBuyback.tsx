"use client";

import { useState } from "react";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { formatUnits, parseEther } from "viem";
import { Flame, Loader2, Repeat } from "lucide-react";
import { CONTRACT_ADDRESSES } from "@/config/chain";
import { ERC20_ABI, PONS_CURVE_ABI, PONS_FEE_ESCROW_ABI } from "@/config/abis";
import { useToast } from "@/components/Toast";
import { useEthPrice } from "@/hooks/useEthPrice";

export type BuybackToken = {
  token: `0x${string}`;
  curve: `0x${string}`;
  symbol: string;
  graduated: boolean;
  nativeQuote: boolean;
};

const USD_PRESETS = [5, 10, 25, 50] as const;
// Slippage on the buyback leg: minOut = simulated output minus 3%
const MIN_OUT_KEEP_PCT = 97n;
// ETH kept back in the wallet for the buy and burn gas
const GAS_MARGIN_WEI = parseEther("0.0003");
const DEAD_ADDRESS = "0x000000000000000000000000000000000000dEaD" as const;

type Stage = "idle" | "claim" | "buy" | "burn";

const STAGE_LABEL: Record<Exclude<Stage, "idle">, string> = {
  claim: "Claiming fees…",
  buy: "Buying…",
  burn: "Burning…",
};

const shortErr = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.toLowerCase().includes("user rejected")) return "Transaction rejected in wallet.";
  return msg.split("\n")[0];
};

const fmtEth = (wei: bigint, d = 5) => Number(formatUnits(wei, 18)).toFixed(d);

// USD → wei at the given ETH price; 0n for empty or invalid input
const usdToWei = (usd: string, ethPriceUsd: number): bigint => {
  const n = Number(usd);
  if (!Number.isFinite(n) || n <= 0 || ethPriceUsd <= 0) return 0n;
  return parseEther((n / ethPriceUsd).toFixed(18));
};

export function ClaimBuyback({
  tokens,
  claimable,
  disabled,
  onBusyChange,
  onDone,
}: {
  tokens: BuybackToken[];
  claimable: bigint;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const publicClient = usePublicClient();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const ethPriceUsd = useEthPrice();

  // Only bonding-curve tokens paired with ETH can be bought straight from the curve
  const eligible = tokens.filter((t) => !t.graduated && t.nativeQuote);
  const [selected, setSelected] = useState<string>("");
  const [usdInput, setUsdInput] = useState<string>("10");
  const [claimFirst, setClaimFirst] = useState(true);
  const [burn, setBurn] = useState(false);
  const [stage, setStage] = useState<Stage>("idle");

  const target = eligible.find((t) => t.token === selected) ?? eligible[0];
  const buyWei = usdToWei(usdInput, ethPriceUsd);
  const doClaim = claimFirst && claimable > 0n;
  const claimableUsd = Number(formatUnits(claimable, 18)) * ethPriceUsd;

  const waitOk = async (hash: `0x${string}`, what: string) => {
    const receipt = await publicClient!.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${what} transaction reverted.`);
  };

  const run = async () => {
    if (!address || !publicClient || !target || buyWei === 0n) return;
    onBusyChange(true);
    // Local copy: the stage state is stale inside this closure
    let current = "idle" as Stage;
    const enter = (s: Stage) => {
      current = s;
      setStage(s);
    };
    try {
      if (doClaim) {
        enter("claim");
        const hash = await writeContractAsync({
          address: CONTRACT_ADDRESSES.feeEscrow,
          abi: PONS_FEE_ESCROW_ABI,
          functionName: "claim",
        });
        await waitOk(hash, "Claim");
        toast.success("Royalties Claimed", `${fmtEth(claimable)} ETH sent to your wallet.`, hash);
      }

      enter("buy");
      const balance = await publicClient.getBalance({ address });
      if (buyWei + GAS_MARGIN_WEI > balance) {
        throw new Error(`Wallet has ${fmtEth(balance)} ETH; the buy needs ${fmtEth(buyWei)} ETH plus gas.`);
      }
      const tokensBefore = await publicClient.readContract({
        address: target.token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [address],
      });
      const sim = await publicClient.simulateContract({
        account: address,
        address: target.curve,
        abi: PONS_CURVE_ABI,
        functionName: "buy",
        args: [buyWei, 0n, address],
        value: buyWei,
      });
      const buyHash = await writeContractAsync({
        address: target.curve,
        abi: PONS_CURVE_ABI,
        functionName: "buy",
        args: [buyWei, (sim.result * MIN_OUT_KEEP_PCT) / 100n, address],
        value: buyWei,
      });
      await waitOk(buyHash, "Buyback");
      const tokensAfter = await publicClient.readContract({
        address: target.token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [address],
      });
      const bought = tokensAfter - tokensBefore;
      toast.success(
        "Buyback Done!",
        `Bought ${Number(formatUnits(bought, 18)).toLocaleString()} $${target.symbol} for $${usdInput} (${fmtEth(buyWei)} ETH).`,
        buyHash
      );

      if (burn && bought > 0n) {
        enter("burn");
        // Burn only what this buyback bought, never older holdings
        await publicClient.simulateContract({
          account: address,
          address: target.token,
          abi: ERC20_ABI,
          functionName: "transfer",
          args: [DEAD_ADDRESS, bought],
        });
        const burnHash = await writeContractAsync({
          address: target.token,
          abi: ERC20_ABI,
          functionName: "transfer",
          args: [DEAD_ADDRESS, bought],
        });
        await waitOk(burnHash, "Burn");
        toast.success("Burned 🔥", `${Number(formatUnits(bought, 18)).toLocaleString()} $${target.symbol} sent to ${DEAD_ADDRESS}.`, burnHash);
      }
    } catch (e) {
      const title =
        current === "burn"
          ? "Burn Failed (tokens are still in your wallet)"
          : current === "buy" && doClaim
            ? "Buyback Failed (claim already went through)"
            : "Buyback Failed";
      toast.error(title, shortErr(e));
    } finally {
      setStage("idle");
      onBusyChange(false);
      onDone();
    }
  };

  if (eligible.length === 0) {
    return (
      <p className="text-xs text-zinc-500">
        Buyback works for your tokens still on the bonding curve. None of your tokens are on the curve right now.
      </p>
    );
  }

  const busy = stage !== "idle";
  const txCount = (doClaim ? 1 : 0) + 1 + (burn ? 1 : 0);

  return (
    <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 space-y-4">
      <div className="flex items-center space-x-2 text-sm font-bold text-white">
        <Repeat className="w-4 h-4 text-emerald-400" />
        <span>Buyback</span>
      </div>

      <div className="grid gap-3 sm:grid-cols-[auto_1fr]">
        <select
          value={target?.token ?? ""}
          onChange={(e) => setSelected(e.target.value)}
          disabled={busy}
          className="bg-black/40 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white font-mono"
        >
          {eligible.map((t) => (
            <option key={t.token} value={t.token}>
              ${t.symbol}
            </option>
          ))}
        </select>
        <label className="flex items-center bg-black/40 border border-zinc-700 rounded-lg px-3 focus-within:border-emerald-400">
          <span className="text-zinc-400 font-mono">$</span>
          <input
            type="number"
            min="0"
            step="1"
            inputMode="decimal"
            value={usdInput}
            onChange={(e) => setUsdInput(e.target.value)}
            disabled={busy}
            className="w-full bg-transparent py-2 px-1 text-sm text-white font-mono outline-none"
            aria-label="Buyback amount in USD"
          />
          <span className="text-xs text-zinc-500 font-mono whitespace-nowrap">≈ {fmtEth(buyWei)} ETH</span>
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        {USD_PRESETS.map((p) => (
          <button
            key={p}
            onClick={() => setUsdInput(String(p))}
            disabled={busy}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
              usdInput === String(p) ? "border-emerald-400 text-emerald-300 bg-emerald-400/10" : "border-zinc-700 text-zinc-400"
            }`}
          >
            ${p}
          </button>
        ))}
        {claimable > 0n && (
          <button
            onClick={() => setUsdInput(claimableUsd.toFixed(2))}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-xs font-bold border border-zinc-700 text-zinc-400"
          >
            All fees (${claimableUsd.toFixed(2)})
          </button>
        )}
      </div>

      <div className="space-y-2 text-sm">
        {claimable > 0n && (
          <label className="flex items-center space-x-2 text-zinc-300 cursor-pointer">
            <input type="checkbox" checked={claimFirst} onChange={(e) => setClaimFirst(e.target.checked)} disabled={busy} />
            <span>Claim {fmtEth(claimable)} ETH fees first</span>
          </label>
        )}
        <label className="flex items-center space-x-2 text-zinc-300 cursor-pointer">
          <input type="checkbox" checked={burn} onChange={(e) => setBurn(e.target.checked)} disabled={busy} />
          <span className="flex items-center gap-1">
            <Flame className="w-4 h-4 text-orange-400" /> Burn the bought tokens
          </span>
        </label>
        {burn && (
          <p className="text-xs text-orange-300/80">
            Only the tokens from this buyback are sent to the dead address {DEAD_ADDRESS.slice(0, 6)}…dEaD. This cannot be undone.
          </p>
        )}
      </div>

      <button
        onClick={run}
        disabled={disabled || busy || buyWei === 0n}
        className="w-full py-3 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-black font-bold text-sm flex items-center justify-center space-x-2 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {busy ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{STAGE_LABEL[stage as Exclude<Stage, "idle">]}</span>
          </>
        ) : (
          <span>
            {doClaim ? "Claim + " : ""}Buy ${usdInput || 0} of ${target.symbol}
            {burn ? " + Burn" : ""}
          </span>
        )}
      </button>
      <p className="text-[11px] text-zinc-500">
        Your wallet signs {txCount} transaction{txCount > 1 ? "s" : ""}. ETH price ${ethPriceUsd.toFixed(0)}; the buy is simulated first with 3% slippage.
      </p>
    </div>
  );
}
