"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { formatUnits } from "viem";
import { Flame, Loader2 } from "lucide-react";
import { NATIVE, PONS_V3, PONS_V3_ESCROW_ABI, PONS_V3_FACTORY_ABI, PONS_V3_HOOK_ABI, v3PoolKey } from "@/config/ponsV3";
import { useToast } from "@/components/Toast";

type V3Token = {
  token: `0x${string}`;
  symbol: string;
  enabled: boolean;
  burnBps: number;
  vestingDays: number;
  heldTax: bigint; // creator tax waiting in the pool for the Pons sweep (all of it is the creator's)
  heldFees: bigint; // trade fees waiting in the pool (split with the protocol on sweep)
  protocolShareBps: number;
};

type PlatformTokenRecord = { token: string; symbol: string };

const SECONDS_PER_DAY = 86400;
const BPS = 10000n;
const fmtEth = (wei: bigint) => Number(formatUnits(wei, 18)).toFixed(5);
// What the creator receives from a token's held fees once Pons sweeps the pool
const creatorPart = (t: V3Token) => t.heldTax + (t.heldFees * (BPS - BigInt(t.protocolShareBps))) / BPS;

/**
 * Buyback & burn for Pons v3 tokens. On v3 a share of the creator fees buys the token back when the pool is swept;
 * the bought tokens vest to the creator, who can burn them. Only the creator's fee recipient can turn it on
 * (factory.setBuybackEnabled), so tokens launched with it off can still get it later.
 */
export function V3BuybackToggle() {
  const toast = useToast();
  const publicClient = usePublicClient();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const [tokens, setTokens] = useState<V3Token[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const { data: claimableNow } = useReadContract({
    address: PONS_V3.feeEscrow,
    abi: PONS_V3_ESCROW_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address, refetchInterval: 10000 },
  });

  const load = useCallback(async () => {
    if (!address || !publicClient) return setTokens([]);
    setLoading(true);
    try {
      const json = await fetch("/api/tokens", { cache: "no-store" }).then((r) => r.json());
      const records: PlatformTokenRecord[] = Array.isArray(json?.tokens) ? json.tokens : [];
      const me = address.toLowerCase();
      const found = await Promise.all(
        records.map(async (r): Promise<V3Token | null> => {
          try {
            const token = r.token as `0x${string}`;
            const info = await publicClient.readContract({ address: PONS_V3.factory, abi: PONS_V3_FACTORY_ABI, functionName: "getLaunchedToken", args: [token] });
            if (!info.exists || info.creatorFeeRecipient.toLowerCase() !== me) return null;
            // The hook's launch record is what the swaps actually follow, so read the switch from there
            const hook = await publicClient.readContract({ address: PONS_V3.factory, abi: PONS_V3_FACTORY_ABI, functionName: "hookOf", args: [token] });
            const { poolId } = v3PoolKey(token, info.pairToken, info.poolFee, info.tickSpacing, hook);
            const [l, heldTax, heldFees] = await Promise.all([
              publicClient.readContract({ address: hook, abi: PONS_V3_HOOK_ABI, functionName: "launches", args: [poolId] }),
              publicClient.readContract({ address: hook, abi: PONS_V3_HOOK_ABI, functionName: "pendingCreatorTax", args: [poolId, NATIVE] }),
              publicClient.readContract({ address: hook, abi: PONS_V3_HOOK_ABI, functionName: "pendingFees", args: [poolId, NATIVE] }),
            ]);
            return {
              token,
              symbol: r.symbol,
              enabled: l[11],
              burnBps: Number(l[8]),
              vestingDays: Math.round(Number(l[12]) / SECONDS_PER_DAY),
              heldTax,
              heldFees,
              protocolShareBps: Number(l[7]),
            };
          } catch {
            return null;
          }
        })
      );
      setTokens(found.filter((t): t is V3Token => t !== null));
    } finally {
      setLoading(false);
    }
  }, [address, publicClient]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (t: V3Token) => {
    if (!address || !publicClient) return;
    setBusy(t.token);
    try {
      const args = [t.token, !t.enabled] as const;
      // Simulate first: a wallet that is not the fee recipient reverts here instead of wasting gas
      await publicClient.simulateContract({ account: address, address: PONS_V3.factory, abi: PONS_V3_FACTORY_ABI, functionName: "setBuybackEnabled", args });
      const hash = await writeContractAsync({ address: PONS_V3.factory, abi: PONS_V3_FACTORY_ABI, functionName: "setBuybackEnabled", args });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction reverted.");
      toast.success(t.enabled ? "Buyback turned off" : "Buyback & burn on 🔥", `$${t.symbol}`, hash);
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message.split("\n")[0] : String(e);
      toast.error("Could not change buyback", msg.toLowerCase().includes("user rejected") ? "Transaction rejected in wallet." : msg);
    } finally {
      setBusy(null);
    }
  };

  const heldTotal = tokens.reduce((sum, t) => sum + creatorPart(t), 0n);
  const claimable = claimableNow ?? 0n;

  return (
    <div className="p-6 sm:p-8 space-y-4 bg-[#121318] border border-zinc-800 rounded-2xl shadow-sm">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="p-3 rounded-xl border border-zinc-800">
          <div className="text-[11px] text-zinc-400 uppercase tracking-wider">Total v3 fees (yours)</div>
          <div className="text-2xl font-bold font-mono text-white">{fmtEth(heldTotal + claimable)} ETH</div>
        </div>
        <div className="p-3 rounded-xl border border-zinc-800">
          <div className="text-[11px] text-zinc-400 uppercase tracking-wider">Still held in pools</div>
          <div className="text-2xl font-bold font-mono text-yellow-300">{fmtEth(heldTotal)} ETH</div>
          <div className="text-[11px] text-zinc-500">waiting for the Pons sweep</div>
        </div>
        <div className="p-3 rounded-xl border border-zinc-800">
          <div className="text-[11px] text-zinc-400 uppercase tracking-wider">Claimable now</div>
          <div className="text-2xl font-bold font-mono text-emerald-400">{fmtEth(claimable)} ETH</div>
          <div className="text-[11px] text-zinc-500">in the v3 fee escrow</div>
        </div>
      </div>
      <div className="space-y-1">
        <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider flex items-center gap-2">
          <Flame className="w-4 h-4 text-orange-400" /> Pons v3 · Fees &amp; buyback per token
        </span>
        <p className="text-xs text-zinc-400">
          When on, part of your creator fees buys your token back each time Pons sweeps the pool. The bought tokens vest to
          you, and you can burn them. Only the token&apos;s fee recipient wallet can switch this.
        </p>
      </div>
      {loading && tokens.length === 0 ? (
        <p className="text-xs text-zinc-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading your v3 tokens…</p>
      ) : tokens.length === 0 ? (
        <p className="text-xs text-zinc-500">No Pons v3 tokens with this wallet as fee recipient.</p>
      ) : (
        <div className="space-y-2">
          {tokens.map((t) => (
            <div key={t.token} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl border border-zinc-800">
              <div className="space-y-0.5">
                <div className="text-sm font-bold text-white">
                  ${t.symbol}{" "}
                  <span className={t.enabled ? "text-emerald-400" : "text-zinc-500"}>{t.enabled ? "· buyback ON" : "· buyback off"}</span>
                </div>
                <div className="text-xs font-mono text-zinc-300">
                  Held: <span className="text-yellow-300">{fmtEth(creatorPart(t))} ETH</span> for you
                  <span className="text-zinc-500">
                    {" "}(creator tax {fmtEth(t.heldTax)} + {100 - t.protocolShareBps / 100}% of trade fees {fmtEth(t.heldFees)})
                  </span>
                  {t.enabled && <span className="text-orange-300"> · with buyback on, about {t.burnBps / 100}% of your share buys ${t.symbol} instead of ETH</span>}
                </div>
                <div className="text-[11px] font-mono text-zinc-500">
                  {t.token} · {t.burnBps / 100}% of the creator share to buybacks · vests {t.vestingDays} days
                </div>
              </div>
              <button
                onClick={() => toggle(t)}
                disabled={busy !== null}
                className={`py-2 px-5 rounded-lg font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-40 shrink-0 transition-colors ${
                  t.enabled ? "bg-zinc-800 hover:bg-zinc-700 text-zinc-200" : "bg-orange-500 hover:bg-orange-400 text-black"
                }`}
              >
                {busy === t.token ? <Loader2 className="w-4 h-4 animate-spin" /> : <Flame className="w-4 h-4" />}
                <span>{t.enabled ? "Turn off" : "Turn on buyback & burn"}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
