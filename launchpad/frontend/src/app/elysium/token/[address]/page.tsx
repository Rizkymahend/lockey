"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAccount, useBalance, useConfig, useReadContract, useSwitchChain, useWriteContract } from "wagmi";
import { readContract, simulateContract, waitForTransactionReceipt } from "wagmi/actions";
import { formatUnits, parseUnits, maxUint256, type Address } from "viem";
import { ArrowLeft, ExternalLink, Globe, Loader2, Send } from "lucide-react";
import { elysiumChain, ELYSIUM_ADDRESSES } from "@/config/chain";
import { ELY_ROUTER_ABI, ERC20_MINI_ABI } from "@/config/abis";
import { logoDisplayUrl } from "@/lib/logo";
import { useToast } from "@/components/Toast";

type Token = {
  token: string; curve: string; creator: string; createdAt: number; name: string; symbol: string; image: string; description: string;
  marketCap: number; priceHype: number; progress: number; raised: number; status: string; royaltyBps: number;
  links: { website: string; twitter: string; telegram: string; discord: string };
};
type Trade = { tx: string; block: number; buy: boolean; who: string; hype: number; tokens: number; marketCap: number };

const SLIPPAGES = [5, 10, 20];
const EXPLORER = elysiumChain.blockExplorers.default.url;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const num = (n: number, d = 4) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : n.toFixed(d));

export default function ElysiumTokenPage({ params }: { params: { address: string } }) {
  const toast = useToast();
  const config = useConfig();
  const { address: wallet, chain, isConnected } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();

  const [token, setToken] = useState<Token | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [usd, setUsd] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(10);
  const [busy, setBusy] = useState<string | null>(null);

  const tokenAddr = params.address as Address;
  const { data: hypeBal, refetch: refetchHype } = useBalance({ address: wallet, chainId: elysiumChain.id });
  const { data: tokenBal, refetch: refetchToken } = useReadContract({
    chainId: elysiumChain.id, address: tokenAddr, abi: ERC20_MINI_ABI, functionName: "balanceOf",
    args: [wallet as Address], query: { enabled: Boolean(wallet) },
  });

  const load = useCallback(async () => {
    try {
      const j = await fetch(`/api/ely/token/${params.address}`).then((r) => r.json());
      if (j.error) throw new Error(j.error);
      setToken(j.token);
      setTrades(j.trades || []);
      setUsd(j.hypeUsd || 0);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [params.address]);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  const trade = async () => {
    if (!wallet) return;
    const value = Number(amount);
    if (!(value > 0)) { toast.error("Enter an amount", ""); return; }
    try {
      if (chain?.id !== elysiumChain.id) {
        setBusy("Switch to Elysium…");
        await switchChainAsync({ chainId: elysiumChain.id });
      }
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
      const keep = BigInt(100 - slippage);
      let hash: `0x${string}`;
      if (side === "buy") {
        const wei = parseUnits(amount, 18);
        setBusy("Getting a quote…");
        // simulate to learn the exact output (works before and after graduation), then protect it with slippage
        const sim = await simulateContract(config, {
          chainId: elysiumChain.id, account: wallet, address: ELYSIUM_ADDRESSES.router, abi: ELY_ROUTER_ABI,
          functionName: "buy", args: [tokenAddr, 1n, deadline], value: wei,
        });
        setBusy("Confirm in your wallet…");
        hash = await writeContractAsync({
          chainId: elysiumChain.id, address: ELYSIUM_ADDRESSES.router, abi: ELY_ROUTER_ABI,
          functionName: "buy", args: [tokenAddr, (sim.result * keep) / 100n, deadline], value: wei,
        });
      } else {
        const wei = parseUnits(amount, 18);
        const allowance = await readContract(config, {
          chainId: elysiumChain.id, address: tokenAddr, abi: ERC20_MINI_ABI, functionName: "allowance", args: [wallet, ELYSIUM_ADDRESSES.router],
        });
        if (allowance < wei) {
          setBusy("Approve the token (one time)…");
          const ah = await writeContractAsync({
            chainId: elysiumChain.id, address: tokenAddr, abi: ERC20_MINI_ABI, functionName: "approve", args: [ELYSIUM_ADDRESSES.router, maxUint256],
          });
          await waitForTransactionReceipt(config, { hash: ah, chainId: elysiumChain.id });
        }
        setBusy("Getting a quote…");
        const sim = await simulateContract(config, {
          chainId: elysiumChain.id, account: wallet, address: ELYSIUM_ADDRESSES.router, abi: ELY_ROUTER_ABI,
          functionName: "sell", args: [tokenAddr, wei, 1n, deadline],
        });
        setBusy("Confirm in your wallet…");
        hash = await writeContractAsync({
          chainId: elysiumChain.id, address: ELYSIUM_ADDRESSES.router, abi: ELY_ROUTER_ABI,
          functionName: "sell", args: [tokenAddr, wei, (sim.result * keep) / 100n, deadline],
        });
      }
      setBusy("Waiting for Elysium…");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: elysiumChain.id });
      if (receipt.status !== "success") throw new Error("Transaction failed on-chain.");
      toast.success(side === "buy" ? "Bought!" : "Sold!", `${amount} ${side === "buy" ? "HYPE" : token?.symbol}`, hash);
      setAmount("");
      refetchHype();
      refetchToken();
      load();
    } catch (e: any) {
      toast.error("Trade failed", String(e?.shortMessage || e?.message || e).split("\n")[0]);
    } finally {
      setBusy(null);
    }
  };

  if (error && !token) {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-4">
        <h2 className="text-2xl font-bold text-white">Token not found</h2>
        <p className="text-sm text-zinc-400">{error}</p>
        <Link href="/elysium" className="text-yellow-400 underline text-sm">Back to Elysium launches</Link>
      </div>
    );
  }
  if (!token) return <div className="py-20 text-center text-zinc-500"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>;

  const graduated = token.status !== "bonding";
  const mcUsd = usd ? `$${num(token.marketCap * usd, 1)}` : `${num(token.marketCap, 2)} HYPE`;
  const balance = side === "buy"
    ? (hypeBal ? `${Number(formatUnits(hypeBal.value, 18)).toFixed(4)} HYPE` : "—")
    : (tokenBal !== undefined ? `${num(Number(formatUnits(tokenBal as bigint, 18)), 2)} ${token.symbol}` : "—");

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-20">
      <Link href="/elysium" className="inline-flex items-center gap-1 text-sm text-zinc-400 hover:text-white"><ArrowLeft className="w-4 h-4" /> Elysium launches</Link>

      <div className="p-6 bg-[#121318] border border-zinc-800 rounded-2xl flex flex-col md:flex-row gap-5 md:items-center justify-between">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-20 h-20 rounded-xl overflow-hidden bg-zinc-950 border border-yellow-500/40 shrink-0 flex items-center justify-center">
            {token.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoDisplayUrl(token.image)} alt="" className="w-full h-full object-cover" />
            ) : <span className="text-3xl">🪙</span>}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-3xl font-extrabold text-white">{token.name}</h1>
              <span className="px-2 py-0.5 rounded-md bg-yellow-400/10 text-yellow-400 font-mono text-xs font-bold border border-yellow-400/30">${token.symbol}</span>
              <span className={`px-2 py-0.5 rounded-md text-xs font-bold border ${graduated ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/40" : "bg-sky-500/10 text-sky-300 border-sky-500/40"}`}>
                {graduated ? "Graduated · Uniswap v4" : "Bonding curve"}
              </span>
            </div>
            {token.description && <p className="text-sm text-zinc-300 max-w-xl line-clamp-2">{token.description}</p>}
            <div className="flex gap-3 text-zinc-400 text-sm">
              {token.links.website && <a href={token.links.website} target="_blank" rel="noopener noreferrer" className="hover:text-white flex items-center gap-1"><Globe className="w-4 h-4" /> Web</a>}
              {token.links.twitter && <a href={token.links.twitter} target="_blank" rel="noopener noreferrer" className="hover:text-white">𝕏</a>}
              {token.links.telegram && <a href={token.links.telegram} target="_blank" rel="noopener noreferrer" className="hover:text-white flex items-center gap-1"><Send className="w-4 h-4" /> TG</a>}
              <a href={`${EXPLORER}/token/${token.token}`} target="_blank" rel="noopener noreferrer" className="hover:text-white flex items-center gap-1"><ExternalLink className="w-4 h-4" /> Explorer</a>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4 text-right shrink-0">
          <div><p className="text-[11px] text-zinc-500">Market cap</p><p className="text-lg font-mono font-bold text-white">{mcUsd}</p></div>
          <div><p className="text-[11px] text-zinc-500">Raised</p><p className="text-lg font-mono font-bold text-white">{num(token.raised, 2)} HYPE</p></div>
          <div><p className="text-[11px] text-zinc-500">Creator</p><a href={`${EXPLORER}/address/${token.creator}`} target="_blank" rel="noopener noreferrer" className="text-sm font-mono text-yellow-300">{short(token.creator)}</a></div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-6">
          <div className="p-5 bg-[#121318] border border-zinc-800 rounded-2xl space-y-2">
            <div className="flex justify-between text-sm"><span className="text-zinc-400">Bonding curve progress</span><span className="font-mono text-white">{graduated ? 100 : token.progress.toFixed(2)}%</span></div>
            <div className="h-2.5 rounded-full bg-zinc-800 overflow-hidden"><div className={`h-full ${graduated ? "bg-emerald-400" : "bg-yellow-400"}`} style={{ width: `${graduated ? 100 : token.progress}%` }} /></div>
            <p className="text-xs text-zinc-500">{graduated ? "Liquidity is in a Uniswap v4 pool on Elysium and the LP is burned. Trading here keeps working through the LOCKEY router." : "At 650 HYPE market cap the curve graduates to Uniswap v4 automatically."}</p>
          </div>

          <div className="p-5 bg-[#121318] border border-zinc-800 rounded-2xl">
            <h2 className="text-sm font-bold text-white mb-3">Trades</h2>
            {trades.length === 0 ? <p className="text-sm text-zinc-500">No trades yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono">
                  <thead className="text-zinc-500"><tr><th className="text-left py-1">Side</th><th className="text-right">HYPE</th><th className="text-right">{token.symbol}</th><th className="text-right">Wallet</th><th className="text-right">Tx</th></tr></thead>
                  <tbody>
                    {trades.map((t) => (
                      <tr key={t.tx + t.buy} className="border-t border-zinc-800/70">
                        <td className={`py-1.5 font-bold ${t.buy ? "text-emerald-400" : "text-rose-400"}`}>{t.buy ? "BUY" : "SELL"}</td>
                        <td className="text-right text-white">{t.hype.toFixed(4)}</td>
                        <td className="text-right text-zinc-300">{num(t.tokens, 0)}</td>
                        <td className="text-right"><a href={`${EXPLORER}/address/${t.who}`} target="_blank" rel="noopener noreferrer" className="text-zinc-400 hover:text-white">{short(t.who)}</a></td>
                        <td className="text-right"><a href={`${EXPLORER}/tx/${t.tx}`} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:text-sky-300">view</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-4 p-5 bg-[#121318] border border-zinc-800 rounded-2xl space-y-4 lg:sticky lg:top-24">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
            {(["buy", "sell"] as const).map((s) => (
              <button key={s} onClick={() => { setSide(s); setAmount(""); }} className={`py-2 rounded-md text-sm font-bold ${side === s ? (s === "buy" ? "bg-emerald-500 text-black" : "bg-rose-500 text-white") : "text-zinc-400"}`}>
                {s === "buy" ? "Buy" : "Sell"}
              </button>
            ))}
          </div>
          <div className="flex justify-between text-xs text-zinc-500"><span>Amount ({side === "buy" ? "HYPE" : token.symbol})</span><span>Balance: {balance}</span></div>
          <input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" className="w-full px-4 py-3 bg-zinc-950 border border-zinc-800 rounded-lg text-white font-mono focus:outline-none focus:border-yellow-500/60" />
          <div className="flex gap-2">
            {(side === "buy" ? ["1", "5", "10", "25"] : ["25", "50", "100"]).map((v) => (
              <button
                key={v}
                onClick={() => {
                  if (side === "buy") setAmount(v);
                  else if (tokenBal !== undefined) setAmount(formatUnits(((tokenBal as bigint) * BigInt(v)) / 100n, 18));
                }}
                className="flex-1 py-1.5 text-xs rounded-md border border-zinc-800 text-zinc-300 hover:border-zinc-600"
              >
                {side === "buy" ? `${v} HYPE` : `${v}%`}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Slippage</span>
            <div className="flex gap-1">
              {SLIPPAGES.map((s) => (
                <button key={s} onClick={() => setSlippage(s)} className={`px-2 py-0.5 rounded ${slippage === s ? "bg-yellow-400 text-black font-bold" : "border border-zinc-800 text-zinc-400"}`}>{s}%</button>
              ))}
            </div>
          </div>
          <button
            onClick={trade}
            disabled={!isConnected || Boolean(busy)}
            className={`w-full py-3 rounded-lg font-bold flex items-center justify-center gap-2 disabled:opacity-50 ${side === "buy" ? "bg-emerald-500 hover:bg-emerald-400 text-black" : "bg-rose-500 hover:bg-rose-400 text-white"}`}
          >
            {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> {busy}</> : !isConnected ? "Connect wallet" : side === "buy" ? `Buy ${token.symbol}` : `Sell ${token.symbol}`}
          </button>
          <p className="text-[11px] text-zinc-500">{(token.royaltyBps + 30) / 100}% fee per trade on the curve ({token.royaltyBps / 100}% creator, 0.3% LOCKEY). You pay and receive native HYPE.</p>
        </div>
      </div>
    </div>
  );
}
