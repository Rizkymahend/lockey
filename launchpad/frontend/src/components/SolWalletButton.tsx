"use client";

import { useState, useRef, useEffect } from "react";
import { Wallet, LogOut, Copy, Check } from "lucide-react";
import { useSolWallet } from "@/lib/solWallet";

// Phantom / Solflare / Backpack connect button for the Solana pages.
export function SolWalletButton() {
  const { address, wallets, connect, disconnect } = useSolWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const pick = async (name: string) => {
    setError(null);
    try { await connect(name); setOpen(false); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        className={address
          ? "flex items-center space-x-2 px-3.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-violet-500/40 rounded-lg text-xs font-mono text-zinc-200"
          : "flex items-center space-x-2 px-4 py-2 bg-violet-500 hover:bg-violet-400 text-white font-semibold text-xs rounded-lg"}
      >
        {address ? (
          <>
            <span className="w-2 h-2 rounded-full bg-violet-400" />
            <span className="font-semibold">{address.slice(0, 4)}…{address.slice(-4)}</span>
          </>
        ) : (
          <>
            <Wallet className="w-4 h-4" />
            <span>Connect Solana</span>
          </>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-60 bg-[#121318] border border-zinc-800 rounded-xl shadow-2xl py-1.5 z-50 text-xs">
          {address ? (
            <>
              <div className="px-3.5 py-2 border-b border-zinc-800/80 font-mono text-[11px] text-zinc-200 break-all">{address}</div>
              <button
                onClick={() => { navigator.clipboard.writeText(address); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
                className="w-full flex items-center space-x-2.5 px-3.5 py-2 text-zinc-300 hover:bg-zinc-900 text-left"
              >
                {copied ? <Check className="w-4 h-4 text-violet-400" /> : <Copy className="w-4 h-4 text-zinc-400" />}
                <span>{copied ? "Copied!" : "Copy Address"}</span>
              </button>
              <button
                onClick={() => { setOpen(false); disconnect(); }}
                className="w-full flex items-center space-x-2.5 px-3.5 py-2 text-rose-400 hover:bg-rose-500/10 text-left"
              >
                <LogOut className="w-4 h-4" />
                <span>Disconnect</span>
              </button>
            </>
          ) : wallets.length ? (
            wallets.map((w) => (
              <button key={w.name} onClick={() => pick(w.name)} className="w-full flex items-center space-x-2.5 px-3.5 py-2 text-zinc-200 hover:bg-zinc-900 text-left">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={w.icon} alt="" className="w-5 h-5 rounded" />
                <span className="font-semibold">{w.name}</span>
              </button>
            ))
          ) : (
            <p className="px-3.5 py-2 text-zinc-400">No Solana wallet found. Install Phantom, Solflare or Backpack.</p>
          )}
          {error && <p className="px-3.5 py-2 text-rose-400">{error}</p>}
        </div>
      )}
    </div>
  );
}
