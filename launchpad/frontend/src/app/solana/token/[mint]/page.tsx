"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ExternalLink, Globe, Loader2, Send } from "lucide-react";
import { logoDisplayUrl } from "@/lib/logo";
import { useToast } from "@/components/Toast";
import { useSolWallet } from "@/lib/solWallet";

type Coin = {
  mint: string; pool: string; name: string; symbol: string; image: string; desc: string; x: string; tg: string; web: string;
  creator: string; feeBps: number; created: number; price: number; mcapSol: number; progress: number; graduated: boolean;
  migrated: boolean; volSol: number; reserveSol: number; solscan: string; meteora: string; jupiter: string;
  trades: { sig: string; t: number; buy: boolean; sol: number; tokens: number; who: string }[];
};

const SLIPPAGES = [5, 10, 20, 30];
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const num = (n: number, d = 4) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : n.toFixed(d));
const img = (i: string) => (!i ? "" : i.startsWith("http") ? i : logoDisplayUrl(`ipfs://${i}`));

export default function SolanaTokenPage({ params }: { params: { mint: string } }) {
  const toast = useToast();
  const sol = useSolWallet();
  const [coin, setCoin] = useState<Coin | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cluster, setCluster] = useState("");
  const [usd, setUsd] = useState(0);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(10);
  const [quote, setQuote] = useState<{ out: number; min: number } | null>(null);
  const [bal, setBal] = useState<{ sol: number; tokens: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const j = await fetch(`/api/sol/coin/${params.mint}`).then((r) => r.json());
      if (j.error) throw new Error(j.error);
      setCoin(j);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [params.mint]);

  const loadBalance = useCallback(async () => {
    if (!sol.address) { setBal(null); return; }
    const j = await fetch(`/api/sol/coin/${params.mint}/balance?wallet=${sol.address}`).then((r) => r.json()).catch(() => null);
    if (j && !j.error) setBal(j);
  }, [params.mint, sol.address]);

  useEffect(() => {
    load();
    fetch("/api/sol/config").then((r) => r.json()).then((c) => { setCluster(c.cluster || ""); setUsd(c.solUsd || 0); }).catch(() => {});
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { loadBalance(); }, [loadBalance]);

  // live quote while typing
  useEffect(() => {
    setQuote(null);
    if (!(Number(amount) > 0) || coin?.graduated) return;
    const t = setTimeout(async () => {
      const j = await fetch(`/api/sol/coin/${params.mint}/quote?side=${side}&amount=${amount}&slippage=${slippage}`).then((r) => r.json()).catch(() => null);
      if (j && !j.error) setQuote({ out: j.out, min: j.min });
    }, 350);
    return () => clearTimeout(t);
  }, [amount, side, slippage, params.mint, coin?.graduated]);

  const trade = async () => {
    if (!sol.address || !(Number(amount) > 0)) return;
    try {
      setBusy("Preparing transaction…");
      const j = await fetch(`/api/sol/coin/${params.mint}/quote?side=${side}&amount=${amount}&slippage=${slippage}&wallet=${sol.address}`).then((r) => r.json());
      if (j.error) throw new Error(j.error);
      setBusy("Confirm in your wallet…");
      const sig = await sol.send(j.tx);
      setBusy("Waiting for Solana…");
      await sol.wait(sig);
      toast.success(side === "buy" ? "Bought!" : "Sold!", `${amount} ${side === "buy" ? "SOL" : coin?.symbol}`);
      setAmount("");
      load();
      loadBalance();
    } catch (e) {
      toast.error("Trade failed", (e as Error).message.split("\n")[0]);
    } finally {
      setBusy(null);
    }
  };

  if (error && !coin) {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-4">
        <h2 className="text-2xl font-bold text-white">Token not found</h2>
        <p className="text-sm text-zinc-400">{error}</p>
        <Link href="/solana" className="text-yellow-400 underline text-sm">Back to Solana launches</Link>
      </div>
    );
  }
  if (!coin) return <div className="py-20 text-center text-zinc-500"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>;

  const showUsd = usd && cluster !== "devnet";
  const mc = showUsd ? `$${num(coin.mcapSol * usd, 1)}` : `${num(coin.mcapSol, 2)} SOL`;

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-20">
      <div className="flex items-center justify-between">
        <Link href="/solana" className="inline-flex items-center gap-1 text-sm text-zinc-400 hover:text-white"><ArrowLeft className="w-4 h-4" /> Solana launches</Link>
        {cluster === "devnet" && <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-sky-400/10 text-sky-300 border border-sky-400/30">DEVNET</span>}
      </div>

      <div className="p-6 bg-[#121318] border border-zinc-800 rounded-2xl flex flex-col md:flex-row gap-5 md:items-center justify-between">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-20 h-20 rounded-xl overflow-hidden bg-zinc-950 border border-violet-500/40 shrink-0 flex items-center justify-center">
            {coin.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={img(coin.image)} alt="" className="w-full h-full object-cover" />
            ) : <span className="text-3xl">🪙</span>}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-3xl font-extrabold text-white">{coin.name}</h1>
              <span className="px-2 py-0.5 rounded-md bg-yellow-400/10 text-yellow-400 font-mono text-xs font-bold border border-yellow-400/30">${coin.symbol}</span>
              <span className={`px-2 py-0.5 rounded-md text-xs font-bold border ${coin.graduated ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/40" : "bg-violet-500/10 text-violet-300 border-violet-500/40"}`}>
                {coin.graduated ? "Graduated · Meteora" : `Bonding curve · ${coin.feeBps / 100}% fee`}
              </span>
            </div>
            {coin.desc && <p className="text-sm text-zinc-300 max-w-xl line-clamp-2">{coin.desc}</p>}
            <div className="flex gap-3 text-zinc-400 text-sm">
              {coin.web && <a href={coin.web} target="_blank" rel="noopener noreferrer" className="hover:text-white flex items-center gap-1"><Globe className="w-4 h-4" /> Web</a>}
              {coin.x && <a href={coin.x} target="_blank" rel="noopener noreferrer" className="hover:text-white">𝕏</a>}
              {coin.tg && <a href={coin.tg} target="_blank" rel="noopener noreferrer" className="hover:text-white flex items-center gap-1"><Send className="w-4 h-4" /> TG</a>}
              <a href={coin.solscan} target="_blank" rel="noopener noreferrer" className="hover:text-white flex items-center gap-1"><ExternalLink className="w-4 h-4" /> Solscan</a>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4 text-right shrink-0">
          <div><p className="text-[11px] text-zinc-500">Market cap</p><p className="text-lg font-mono font-bold text-white">{mc}</p></div>
          <div><p className="text-[11px] text-zinc-500">Volume</p><p className="text-lg font-mono font-bold text-white">{num(coin.volSol, 2)} SOL</p></div>
          <div><p className="text-[11px] text-zinc-500">Creator</p><span className="text-sm font-mono text-yellow-300">{short(coin.creator)}</span></div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-6">
          <div className="p-5 bg-[#121318] border border-zinc-800 rounded-2xl space-y-2">
            <div className="flex justify-between text-sm"><span className="text-zinc-400">Bonding curve progress</span><span className="font-mono text-white">{coin.progress.toFixed(2)}%</span></div>
            <div className="h-2.5 rounded-full bg-zinc-800 overflow-hidden"><div className={`h-full ${coin.graduated ? "bg-emerald-400" : "bg-violet-400"}`} style={{ width: `${Math.min(100, coin.progress)}%` }} /></div>
            <p className="text-xs text-zinc-500">{coin.reserveSol.toFixed(3)} SOL in the curve. At graduation liquidity moves to a Meteora DAMM v2 pool and is locked forever.</p>
          </div>

          <div className="p-5 bg-[#121318] border border-zinc-800 rounded-2xl">
            <h2 className="text-sm font-bold text-white mb-3">Trades</h2>
            {coin.trades.length === 0 ? <p className="text-sm text-zinc-500">No trades yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono">
                  <thead className="text-zinc-500"><tr><th className="text-left py-1">Side</th><th className="text-right">SOL</th><th className="text-right">{coin.symbol}</th><th className="text-right">Wallet</th><th className="text-right">Tx</th></tr></thead>
                  <tbody>
                    {coin.trades.map((t) => (
                      <tr key={t.sig} className="border-t border-zinc-800/70">
                        <td className={`py-1.5 font-bold ${t.buy ? "text-emerald-400" : "text-rose-400"}`}>{t.buy ? "BUY" : "SELL"}</td>
                        <td className="text-right text-white">{t.sol.toFixed(4)}</td>
                        <td className="text-right text-zinc-300">{num(t.tokens, 0)}</td>
                        <td className="text-right text-zinc-400">{short(t.who)}</td>
                        <td className="text-right"><a href={`https://solscan.io/tx/${t.sig}${cluster === "devnet" ? "?cluster=devnet" : ""}`} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:text-sky-300">view</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-4 p-5 bg-[#121318] border border-zinc-800 rounded-2xl space-y-4 lg:sticky lg:top-24">
          {coin.graduated ? (
            <div className="space-y-3 text-sm text-zinc-300">
              <p>This coin graduated. Trade it on Meteora or Jupiter:</p>
              <a href={coin.jupiter} target="_blank" rel="noopener noreferrer" className="block text-center py-2.5 rounded-lg bg-violet-500 text-white font-bold">Trade on Jupiter</a>
              <a href={coin.meteora} target="_blank" rel="noopener noreferrer" className="block text-center py-2.5 rounded-lg border border-zinc-700 text-zinc-200">Open on Meteora</a>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
                {(["buy", "sell"] as const).map((s) => (
                  <button key={s} onClick={() => { setSide(s); setAmount(""); }} className={`py-2 rounded-md text-sm font-bold ${side === s ? (s === "buy" ? "bg-emerald-500 text-black" : "bg-rose-500 text-white") : "text-zinc-400"}`}>
                    {s === "buy" ? "Buy" : "Sell"}
                  </button>
                ))}
              </div>
              <div className="flex justify-between text-xs text-zinc-500">
                <span>Amount ({side === "buy" ? "SOL" : coin.symbol})</span>
                <span>Balance: {bal ? (side === "buy" ? `${bal.sol.toFixed(4)} SOL` : `${num(bal.tokens, 2)} ${coin.symbol}`) : "—"}</span>
              </div>
              <input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" className="w-full px-4 py-3 bg-zinc-950 border border-zinc-800 rounded-lg text-white font-mono focus:outline-none focus:border-yellow-500/60" />
              <div className="flex gap-2">
                {(side === "buy" ? ["0.05", "0.1", "0.5", "1"] : ["25", "50", "100"]).map((v) => (
                  <button
                    key={v}
                    onClick={() => (side === "buy" ? setAmount(v) : bal && setAmount(String(Math.floor(bal.tokens * Number(v) / 100 * 1e6) / 1e6)))}
                    className="flex-1 py-1.5 text-xs rounded-md border border-zinc-800 text-zinc-300 hover:border-zinc-600"
                  >
                    {side === "buy" ? `${v} SOL` : `${v}%`}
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
              {quote && (
                <p className="text-xs text-zinc-400">
                  You get ≈ <span className="text-white font-mono">{side === "buy" ? `${num(quote.out, 2)} ${coin.symbol}` : `${quote.out.toFixed(4)} SOL`}</span>
                  {" "}(min {side === "buy" ? num(quote.min, 2) : quote.min.toFixed(4)})
                </p>
              )}
              <button
                onClick={trade}
                disabled={!sol.address || Boolean(busy)}
                className={`w-full py-3 rounded-lg font-bold flex items-center justify-center gap-2 disabled:opacity-50 ${side === "buy" ? "bg-emerald-500 hover:bg-emerald-400 text-black" : "bg-rose-500 hover:bg-rose-400 text-white"}`}
              >
                {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> {busy}</> : !sol.address ? "Connect a Solana wallet" : side === "buy" ? `Buy ${coin.symbol}` : `Sell ${coin.symbol}`}
              </button>
              <p className="text-[11px] text-zinc-500">{coin.feeBps / 100}% fee per trade, paid in SOL.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
