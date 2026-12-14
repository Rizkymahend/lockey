"use client";

// Solana wallets through the Wallet Standard (Phantom, Solflare, Backpack, OKX, ...). No keys ever touch the site:
// the server builds the transaction, the wallet signs and sends it. Ported from Fletch Launch's wallet.js.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import bs58 from "bs58";

type StdAccount = { address: string };
type StdWallet = {
  name: string;
  icon: string;
  chains?: string[];
  features: Record<string, any>;
};

const LAST_KEY = "lockey-sol-wallet";
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const usable = (w: StdWallet) =>
  w?.chains?.some((c) => c.startsWith("solana:")) && w.features?.["standard:connect"] && w.features?.["solana:signAndSendTransaction"];

type SolWalletState = {
  address: string | null;
  wallets: { name: string; icon: string }[];
  chain: string;
  setChain: (c: string) => void;
  connect: (name: string) => Promise<string>;
  disconnect: () => Promise<void>;
  send: (b64: string) => Promise<string>;
  wait: (sig: string, ms?: number) => Promise<boolean>;
};

const Ctx = createContext<SolWalletState | null>(null);

export function SolWalletProvider({ children }: { children: ReactNode }) {
  const found = useRef(new Map<string, StdWallet>());
  const current = useRef<{ wallet: StdWallet | null; account: StdAccount | null }>({ wallet: null, account: null });
  const [address, setAddress] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ name: string; icon: string }[]>([]);
  const [chain, setChain] = useState("solana:devnet");

  const use = useCallback((w: StdWallet, account: StdAccount | null) => {
    current.current = { wallet: w, account };
    setAddress(account?.address || null);
    try { localStorage.setItem(LAST_KEY, w.name); } catch {}
    const ev = w.features["standard:events"];
    if (ev && !(w as any).__lockey) {
      (w as any).__lockey = true;
      ev.on("change", ({ accounts }: { accounts?: StdAccount[] }) => {
        if (current.current.wallet === w && accounts) {
          current.current.account = accounts[0] || null;
          setAddress(accounts[0]?.address || null);
        }
      });
    }
  }, []);

  useEffect(() => {
    const register = (...ws: StdWallet[]) => {
      for (const w of ws) if (usable(w)) found.current.set(w.name, w);
      setWallets([...found.current.values()].map((w) => ({ name: w.name, icon: w.icon })));
      return () => {};
    };
    const api = Object.freeze({ register });
    const onRegister = (e: Event) => { try { (e as CustomEvent).detail(api); } catch {} };
    window.addEventListener("wallet-standard:register-wallet", onRegister);
    try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api })); } catch {}

    // reconnect quietly to the last wallet once it registered
    const t = setTimeout(async () => {
      let last = "";
      try { last = localStorage.getItem(LAST_KEY) || ""; } catch {}
      const w = found.current.get(last);
      if (!w) return;
      try {
        const { accounts } = await w.features["standard:connect"].connect({ silent: true });
        if (accounts?.length) use(w, accounts[0]);
      } catch {}
    }, 400);

    // which cluster the server runs on (devnet while testing, mainnet later)
    fetch("/api/sol/config").then((r) => r.json()).then((c) => c?.chain && setChain(c.chain)).catch(() => {});

    return () => { clearTimeout(t); window.removeEventListener("wallet-standard:register-wallet", onRegister); };
  }, [use]);

  const connect = useCallback(async (name: string) => {
    const w = found.current.get(name);
    if (!w) throw new Error("Wallet not found");
    const { accounts } = await w.features["standard:connect"].connect();
    if (!accounts?.length) throw new Error("No account shared");
    use(w, accounts[0]);
    return accounts[0].address as string;
  }, [use]);

  const disconnect = useCallback(async () => {
    try { await current.current.wallet?.features["standard:disconnect"]?.disconnect(); } catch {}
    current.current = { wallet: null, account: null };
    setAddress(null);
    try { localStorage.removeItem(LAST_KEY); } catch {}
  }, []);

  // sign a server-built transaction (base64) and send it; returns the signature (base58)
  const send = useCallback(async (b64: string) => {
    const { wallet, account } = current.current;
    if (!wallet || !account) throw new Error("Connect a Solana wallet first");
    const f = wallet.features["solana:signAndSendTransaction"];
    const [r] = await f.signAndSendTransaction({ account, transaction: fromB64(b64), chain, options: { preflightCommitment: "confirmed" } });
    return bs58.encode(r.signature);
  }, [chain]);

  const wait = useCallback(async (sig: string, ms = 90_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await fetch(`/api/sol/tx/${sig}`).then((x) => x.json()).catch(() => ({}));
      if (r.err) throw new Error("Transaction failed on-chain");
      if (r.status === "confirmed" || r.status === "finalized") return true;
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    throw new Error("Not confirmed yet. Check your wallet history.");
  }, []);

  return (
    <Ctx.Provider value={{ address, wallets, chain, setChain, connect, disconnect, send, wait }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSolWallet() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSolWallet must be used inside SolWalletProvider");
  return v;
}
