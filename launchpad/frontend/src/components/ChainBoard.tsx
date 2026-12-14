"use client";

import Link from "next/link";
import { Rocket, Search, RefreshCw } from "lucide-react";
import { useState } from "react";
import { logoDisplayUrl } from "@/lib/logo";

export type BoardCoin = {
  id: string; // token address / mint
  name: string;
  symbol: string;
  image: string;
  marketCap: number; // in the chain's native coin
  progress: number; // 0-100
  graduated: boolean;
  createdAt: number; // unix seconds
};

const ago = (t: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - t));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n >= 10 ? n.toFixed(1) : n.toFixed(3));

// Token list for the Elysium and Solana boards (Robinhood keeps its own pages).
export function ChainBoard(props: {
  chain: "elysium" | "solana";
  title: string;
  subtitle: string;
  unit: string;
  usd: number; // price of the native coin in USD (0 = unknown)
  coins: BoardCoin[];
  loading: boolean;
  notice?: string | null;
  badge?: string;
  onRefresh: () => void;
}) {
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"new" | "soon" | "graduated">("new");
  const s = q.trim().toLowerCase();
  const list = props.coins
    .filter((c) => !s || c.id.toLowerCase() === s || c.name.toLowerCase().includes(s) || c.symbol.toLowerCase().includes(s))
    .filter((c) => (tab === "graduated" ? c.graduated : tab === "soon" ? !c.graduated && c.progress >= 40 : !c.graduated))
    .sort((a, b) => (tab === "soon" ? b.progress - a.progress : b.createdAt - a.createdAt));

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-20">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-3xl font-extrabold text-white tracking-tight">{props.title}</h1>
            {props.badge && <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-sky-400/10 text-sky-300 border border-sky-400/30">{props.badge}</span>}
          </div>
          <p className="text-sm text-zinc-400">{props.subtitle}</p>
        </div>
        <Link
          href={`/create?chain=${props.chain}`}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-yellow-400 hover:bg-yellow-300 text-black font-bold rounded-lg text-sm"
        >
          <Rocket className="w-4 h-4" /> Launch on {props.chain === "elysium" ? "Elysium" : "Solana"}
        </Link>
      </div>

      {props.notice && <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm">{props.notice}</div>}

      <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
        <div className="flex gap-1 p-1 rounded-lg bg-zinc-900 border border-zinc-800 w-fit">
          {(["new", "soon", "graduated"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`px-3 py-1 rounded-md text-xs font-semibold ${tab === t ? "bg-yellow-400 text-black" : "text-zinc-400 hover:text-white"}`}>
              {t === "new" ? "New" : t === "soon" ? "About to graduate" : "Graduated"}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, ticker or address" className="pl-9 pr-3 py-2 w-64 max-w-full bg-zinc-950 border border-zinc-800 rounded-lg text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-yellow-500/60" />
          </div>
          <button onClick={props.onRefresh} className="p-2 rounded-lg border border-zinc-800 text-zinc-400 hover:text-white" title="Refresh">
            <RefreshCw className={`w-4 h-4 ${props.loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {list.length === 0 ? (
        <div className="py-16 text-center text-zinc-500 text-sm border border-dashed border-zinc-800 rounded-2xl">
          {props.loading ? "Loading tokens…" : "No tokens here yet. Be the first to launch one."}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {list.map((c) => (
            <Link key={c.id} href={`/${props.chain}/token/${c.id}`} className="group p-4 bg-[#121318] border border-zinc-800 hover:border-yellow-500/50 rounded-2xl space-y-3 transition">
              <div className="flex items-center gap-3">
                <div className="w-14 h-14 rounded-xl overflow-hidden bg-zinc-950 border border-zinc-800 shrink-0 flex items-center justify-center">
                  {c.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={logoDisplayUrl(c.image)} alt="" className="w-full h-full object-cover" />
                  ) : <span className="text-xl">🪙</span>}
                </div>
                <div className="min-w-0">
                  <p className="font-bold text-white truncate group-hover:text-yellow-300">{c.name || "Unnamed"}</p>
                  <p className="text-xs font-mono text-yellow-400">${c.symbol}</p>
                  <p className="text-[11px] text-zinc-500">{ago(c.createdAt)}</p>
                </div>
                <div className="ml-auto text-right">
                  <p className="text-[11px] text-zinc-500">Market cap</p>
                  <p className="text-sm font-mono font-bold text-white">{props.usd ? `$${fmt(c.marketCap * props.usd)}` : `${fmt(c.marketCap)} ${props.unit}`}</p>
                </div>
              </div>
              <div>
                <div className="flex justify-between text-[11px] text-zinc-500 mb-1">
                  <span>{c.graduated ? "Graduated" : "Bonding curve"}</span>
                  <span>{c.graduated ? "100" : c.progress.toFixed(1)}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div className={`h-full ${c.graduated ? "bg-emerald-400" : "bg-yellow-400"}`} style={{ width: `${c.graduated ? 100 : Math.min(100, c.progress)}%` }} />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
