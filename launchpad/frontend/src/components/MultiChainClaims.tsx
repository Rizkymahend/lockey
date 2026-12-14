"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAccount, useBalance, useConfig, useReadContract, useSwitchChain, useWriteContract } from "wagmi";
import { waitForTransactionReceipt } from "wagmi/actions";
import { parseAbi, type Address } from "viem";
import { Loader2 } from "lucide-react";
import { elysiumChain, ELYSIUM_ADDRESSES, elysiumLive } from "@/config/chain";
import { ELY_FEE_MANAGER_ABI } from "@/config/abis";
import { useSolWallet } from "@/lib/solWallet";
import { useToast } from "@/components/Toast";
import { SolWalletButton } from "@/components/SolWalletButton";

const WHYPE_ABI = parseAbi(["function balanceOf(address) view returns (uint256)", "function withdraw(uint256 amount)"]);

type ElyCoin = { token: string; name: string; symbol: string; claimable: number };
type SolCoin = { mint: string; pool: string; name: string; symbol: string; unclaimed: number };

// Creator fees on Elysium (claimed as WHYPE, one click to unwrap) and Solana (claimed as SOL).
export function MultiChainClaims() {
  const toast = useToast();
  const config = useConfig();
  const { address, chain } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const sol = useSolWallet();

  const [ely, setEly] = useState<ElyCoin[]>([]);
  const [solCoins, setSolCoins] = useState<SolCoin[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const { data: whypeBal, refetch: refetchWhype } = useReadContract({
    chainId: elysiumChain.id, address: ELYSIUM_ADDRESSES.whype, abi: WHYPE_ABI, functionName: "balanceOf",
    args: [address as Address], query: { enabled: Boolean(address) && elysiumLive },
  });
  useBalance({ address, chainId: elysiumChain.id });

  const loadEly = useCallback(async () => {
    if (!address || !elysiumLive) return setEly([]);
    const j = await fetch(`/api/ely/creator/${address}`).then((r) => r.json()).catch(() => ({}));
    setEly(j.tokens || []);
  }, [address]);
  const loadSol = useCallback(async () => {
    if (!sol.address) return setSolCoins([]);
    const j = await fetch(`/api/sol/creator/${sol.address}`).then((r) => r.json()).catch(() => ({}));
    setSolCoins(j.coins || []);
  }, [sol.address]);
  useEffect(() => { loadEly(); }, [loadEly]);
  useEffect(() => { loadSol(); }, [loadSol]);

  const onElysium = async () => {
    if (chain?.id !== elysiumChain.id) await switchChainAsync({ chainId: elysiumChain.id });
  };

  const claimEly = async () => {
    const tokens = ely.filter((c) => c.claimable > 0).map((c) => c.token as Address);
    if (!tokens.length) return;
    try {
      setBusy("ely");
      await onElysium();
      const hash = await writeContractAsync({ chainId: elysiumChain.id, address: ELYSIUM_ADDRESSES.feeManager, abi: ELY_FEE_MANAGER_ABI, functionName: "claimCreatorFeesMultiple", args: [tokens] });
      await waitForTransactionReceipt(config, { hash, chainId: elysiumChain.id });
      toast.success("Fees claimed", "Paid as WHYPE. Unwrap below to get HYPE.", hash);
      loadEly();
      refetchWhype();
    } catch (e: any) {
      toast.error("Claim failed", String(e?.shortMessage || e?.message).split("\n")[0]);
    } finally { setBusy(null); }
  };

  const unwrap = async () => {
    if (!whypeBal) return;
    try {
      setBusy("unwrap");
      await onElysium();
      const hash = await writeContractAsync({ chainId: elysiumChain.id, address: ELYSIUM_ADDRESSES.whype, abi: WHYPE_ABI, functionName: "withdraw", args: [whypeBal as bigint] });
      await waitForTransactionReceipt(config, { hash, chainId: elysiumChain.id });
      toast.success("Unwrapped", "WHYPE → HYPE", hash);
      refetchWhype();
    } catch (e: any) {
      toast.error("Unwrap failed", String(e?.shortMessage || e?.message).split("\n")[0]);
    } finally { setBusy(null); }
  };

  const claimSol = async () => {
    const pools = solCoins.filter((c) => c.unclaimed > 0).map((c) => c.pool);
    if (!pools.length || !sol.address) return;
    try {
      setBusy("sol");
      const j = await fetch("/api/sol/creator-claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: sol.address, pools: pools.slice(0, 20) }) }).then((r) => r.json());
      if (j.error) throw new Error(j.error);
      for (const tx of j.txs as string[]) await sol.wait(await sol.send(tx));
      toast.success("Fees collected", "SOL sent to your wallet.");
      loadSol();
    } catch (e) {
      toast.error("Collect failed", (e as Error).message.split("\n")[0]);
    } finally { setBusy(null); }
  };

  const elyTotal = ely.reduce((s, c) => s + c.claimable, 0);
  const solTotal = solCoins.reduce((s, c) => s + c.unclaimed, 0);
  const whype = whypeBal ? Number(whypeBal as bigint) / 1e18 : 0;

  return (
    <div className={`grid grid-cols-1 gap-6 ${elysiumLive ? "md:grid-cols-2" : ""}`}>
      {/* LOCKEY-curve Elysium fees: only once those contracts are live (Montra fees are claimed on Montra) */}
      {elysiumLive && (
      <section className="p-5 bg-[#121318] border border-zinc-800 rounded-2xl space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-white">Elysium fees</h2>
          <span className="font-mono text-yellow-300">{elyTotal.toFixed(4)} HYPE</span>
        </div>
        {!elysiumLive ? <p className="text-sm text-zinc-500">LOCKEY on Elysium is not deployed yet.</p>
          : !address ? <p className="text-sm text-zinc-500">Connect your EVM wallet to see your Elysium coins.</p>
          : ely.length === 0 ? <p className="text-sm text-zinc-500">No Elysium coins launched from this wallet.</p>
          : (
            <ul className="space-y-1 text-sm">
              {ely.map((c) => (
                <li key={c.token} className="flex justify-between"><Link href={`/elysium/token/${c.token}`} className="text-zinc-300 hover:text-white">${c.symbol}</Link><span className="font-mono text-zinc-400">{c.claimable.toFixed(4)}</span></li>
              ))}
            </ul>
          )}
        <div className="flex gap-2">
          <button onClick={claimEly} disabled={!elyTotal || Boolean(busy)} className="flex-1 py-2 rounded-lg bg-yellow-400 text-black font-bold text-sm disabled:opacity-40 flex items-center justify-center gap-2">
            {busy === "ely" && <Loader2 className="w-4 h-4 animate-spin" />} Claim all
          </button>
          {whype > 0 && (
            <button onClick={unwrap} disabled={Boolean(busy)} className="flex-1 py-2 rounded-lg border border-zinc-700 text-zinc-200 text-sm disabled:opacity-40 flex items-center justify-center gap-2">
              {busy === "unwrap" && <Loader2 className="w-4 h-4 animate-spin" />} Unwrap {whype.toFixed(4)} WHYPE
            </button>
          )}
        </div>
      </section>
      )}

      <section className="p-5 bg-[#121318] border border-zinc-800 rounded-2xl space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-white">Solana fees</h2>
          <span className="font-mono text-violet-300">{solTotal.toFixed(4)} SOL</span>
        </div>
        {!sol.address ? (
          <div className="flex items-center justify-between gap-3"><p className="text-sm text-zinc-500">Connect the Solana wallet you launched with.</p><SolWalletButton /></div>
        ) : solCoins.length === 0 ? <p className="text-sm text-zinc-500">No Solana coins launched from this wallet.</p> : (
          <ul className="space-y-1 text-sm">
            {solCoins.map((c) => (
              <li key={c.mint} className="flex justify-between"><Link href={`/solana/token/${c.mint}`} className="text-zinc-300 hover:text-white">${c.symbol}</Link><span className="font-mono text-zinc-400">{c.unclaimed.toFixed(4)}</span></li>
            ))}
          </ul>
        )}
        <button onClick={claimSol} disabled={!solTotal || Boolean(busy)} className="w-full py-2 rounded-lg bg-violet-500 text-white font-bold text-sm disabled:opacity-40 flex items-center justify-center gap-2">
          {busy === "sol" && <Loader2 className="w-4 h-4 animate-spin" />} Collect all
        </button>
      </section>
    </div>
  );
}
