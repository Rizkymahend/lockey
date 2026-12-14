"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccount, useConnect, usePublicClient, useSwitchChain, useWalletClient } from "wagmi";
import { formatUnits, parseAbi, type Address } from "viem";
import { Loader2, ShieldCheck, AlertTriangle, CheckCircle2 } from "lucide-react";
import { elysiumChain } from "@/config/chain";
import { deployLockey, TOTAL_STEPS, type DeployState } from "@/lib/elyDeploy";
import { useSolWallet } from "@/lib/solWallet";
import { SolWalletButton } from "@/components/SolWalletButton";

const PW_KEY = "lockey-admin-pw";
const ELY_MAINNET_RPC = "https://rpc.elysium.kinetiq.xyz";
const FEE_ABI = parseAbi(["function claimableProtocolFees(address token) view returns (uint256)"]);
const FACTORY_ABI = parseAbi(["function withdrawProtocolFeesMultiple(address[] tokens, address recipient)", "function owner() view returns (address)"]);

type Status = {
  elysium: { rpc: string; local: boolean; factory: string; router: string; feeManager: string; migrationManager: string; deployBlock: string };
  solana: { cluster: string; hasHelius: boolean; rpcOverride: string };
};
type SolAdmin = { configs: Record<string, { address: string; feeWallet: string }>; unclaimed: number; coins: number; error: string; site: { launching: boolean } };

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="p-6 bg-[#121318] border border-zinc-800 rounded-2xl space-y-4">
    <h2 className="text-xl font-bold text-white">{title}</h2>
    {children}
  </section>
);
const Btn = (p: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "yellow" | "violet" | "ghost" }) => (
  <button
    {...p}
    className={`px-4 py-2 rounded-lg text-sm font-bold disabled:opacity-40 inline-flex items-center gap-2 ${
      p.tone === "violet" ? "bg-violet-500 text-white" : p.tone === "ghost" ? "border border-zinc-700 text-zinc-200" : "bg-yellow-400 text-black"
    } ${p.className || ""}`}
  />
);

export default function AdminPage() {
  const [pw, setPw] = useState("");
  const [authed, setAuthed] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  const [restart, setRestart] = useState(false);

  const api = useCallback(async (path: string, body?: unknown) => {
    const r = await fetch(`/api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", "x-lockey-admin": pw },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j?.error) throw new Error(j?.error || `HTTP ${r.status}`);
    return j;
  }, [pw]);

  const loadStatus = useCallback(async () => {
    try { setStatus(await api("admin/status")); setAuthed(true); try { sessionStorage.setItem(PW_KEY, pw); } catch {} }
    catch (e) { setAuthed(false); setMsg({ tone: "err", text: (e as Error).message }); }
  }, [api, pw]);

  useEffect(() => { try { const s = sessionStorage.getItem(PW_KEY); if (s) setPw(s); } catch {} }, []);
  useEffect(() => { if (pw && !authed) loadStatus(); }, [pw]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveEnv = async (updates: Record<string, string>, note: string) => {
    await api("admin/env", { updates });
    setRestart(true);
    setMsg({ tone: "ok", text: `${note} Saved. Restart LOCKEY (double-click D:\\Claude\\lockey\\restart-lockey.cmd), then reload this page.` });
    await loadStatus();
  };

  if (!authed) {
    return (
      <div className="max-w-sm mx-auto py-20 space-y-4">
        <h1 className="text-2xl font-bold text-white flex items-center gap-2"><ShieldCheck className="w-6 h-6 text-yellow-400" /> LOCKEY Admin</h1>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Admin password" className="w-full px-4 py-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-white" />
        <Btn onClick={loadStatus} disabled={!pw}>Open</Btn>
        <p className="text-xs text-zinc-500">Set LOCKEY_ADMIN_PASSWORD (12+ characters) in .env.local</p>
        {msg && <p className="text-sm text-rose-400">{msg.text}</p>}
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-20">
      <h1 className="text-3xl font-extrabold text-white flex items-center gap-2"><ShieldCheck className="w-7 h-7 text-yellow-400" /> LOCKEY Admin</h1>
      {msg && (
        <div className={`p-4 rounded-xl text-sm border ${msg.tone === "err" ? "border-rose-500/40 bg-rose-500/10 text-rose-200" : msg.tone === "ok" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" : "border-sky-500/40 bg-sky-500/10 text-sky-200"}`}>
          {msg.text}
        </div>
      )}
      {restart && <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> Settings changed: restart LOCKEY before continuing.</div>}
      {status && <ElysiumAdmin status={status} api={api} saveEnv={saveEnv} setMsg={setMsg} blocked={restart} />}
      {status && <SolanaAdmin status={status} api={api} saveEnv={saveEnv} setMsg={setMsg} blocked={restart} />}
    </div>
  );
}

type AdminProps = {
  status: Status;
  api: (path: string, body?: unknown) => Promise<any>;
  saveEnv: (u: Record<string, string>, note: string) => Promise<void>;
  setMsg: (m: { tone: "ok" | "err" | "info"; text: string } | null) => void;
  blocked: boolean;
};

function ElysiumAdmin({ status, api, saveEnv, setMsg, blocked }: AdminProps) {
  const e = status.elysium;
  const { address, chain, isConnected } = useAccount();
  const { connectors, connect } = useConnect();
  const { switchChainAsync } = useSwitchChain();
  const { data: walletClient } = useWalletClient({ chainId: elysiumChain.id });
  const publicClient = usePublicClient({ chainId: elysiumChain.id });
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [fees, setFees] = useState<{ tokens: Address[]; total: bigint } | null>(null);
  const deployed = Boolean(e.factory && e.router);

  const loadFees = useCallback(async () => {
    if (!deployed || e.local || !publicClient) return;
    const j = await fetch("/api/ely/tokens").then((r) => r.json()).catch(() => ({ tokens: [] }));
    const tokens = (j.tokens || []).map((t: { token: Address }) => t.token) as Address[];
    const amounts = await Promise.all(tokens.map((t) => publicClient.readContract({ address: e.feeManager as Address, abi: FEE_ABI, functionName: "claimableProtocolFees", args: [t] }).catch(() => 0n)));
    setFees({ tokens: tokens.filter((_, i) => amounts[i] > 0n), total: amounts.reduce((a, b) => a + b, 0n) });
  }, [deployed, e.local, e.feeManager, publicClient]);
  useEffect(() => { loadFees(); }, [loadFees]);

  const runDeploy = async () => {
    if (!walletClient || !publicClient || !address) return;
    setBusy(true);
    setLog([]);
    setMsg(null);
    try {
      if (chain?.id !== elysiumChain.id) await switchChainAsync({ chainId: elysiumChain.id });
      const prev = await api("admin/deploy-state").catch(() => null);
      const final: DeployState = await deployLockey({
        account: address,
        client: publicClient as never,
        log: (m) => setLog((l) => [...l, m]),
        save: (s) => { api("admin/deploy-state", s).catch(() => {}); },
        async send(tx) {
          setLog((l) => [...l, `   → confirm "${tx.label}" in your wallet`]);
          const hash = await walletClient.sendTransaction({ to: tx.to, data: tx.data, account: address, chain: elysiumChain } as never);
          const r = await publicClient.waitForTransactionReceipt({ hash });
          if (r.status !== "success") throw new Error(`${tx.label} failed on-chain (${hash})`);
          return r;
        },
      }, prev);
      await saveEnv({
        NEXT_PUBLIC_ELY_FACTORY: final.factory!, NEXT_PUBLIC_ELY_ROUTER: final.router!,
        NEXT_PUBLIC_ELY_FEE_MANAGER: final.feeManager!, NEXT_PUBLIC_ELY_MIGRATION_MANAGER: final.migrationManager!,
        NEXT_PUBLIC_ELY_DEPLOY_BLOCK: final.deployBlock || "0",
      }, "LOCKEY is deployed on Elysium mainnet.");
    } catch (err: any) {
      setMsg({ tone: "err", text: `Deploy stopped: ${String(err?.shortMessage || err?.message).split("\n")[0]}. Press Deploy again to continue where it stopped.` });
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    if (!walletClient || !publicClient || !address || !fees?.tokens.length) return;
    setBusy(true);
    try {
      if (chain?.id !== elysiumChain.id) await switchChainAsync({ chainId: elysiumChain.id });
      const hash = await walletClient.writeContract({ address: e.factory as Address, abi: FACTORY_ABI, functionName: "withdrawProtocolFeesMultiple", args: [fees.tokens, address], account: address, chain: elysiumChain });
      await publicClient.waitForTransactionReceipt({ hash });
      setMsg({ tone: "ok", text: "Platform fees withdrawn to your wallet (as WHYPE)." });
      loadFees();
    } catch (err: any) {
      setMsg({ tone: "err", text: String(err?.shortMessage || err?.message).split("\n")[0] });
    } finally { setBusy(false); }
  };

  return (
    <Card title="Elysium">
      <p className="text-sm text-zinc-400">
        Network: <span className="font-mono text-white">{e.local ? "local test fork (not real)" : "Elysium mainnet"}</span> · RPC <span className="font-mono">{e.rpc}</span>
      </p>
      {e.local ? (
        <div className="space-y-2">
          <p className="text-sm text-zinc-300">LOCKEY is pointed at the local test copy of Elysium. Switch to mainnet to deploy for real (the test addresses are removed).</p>
          <Btn disabled={blocked} onClick={() => saveEnv({
            NEXT_PUBLIC_ELY_RPC_URL: ELY_MAINNET_RPC, ELYSIUM_RPC_URL: ELY_MAINNET_RPC,
            NEXT_PUBLIC_ELY_FACTORY: "", NEXT_PUBLIC_ELY_ROUTER: "", NEXT_PUBLIC_ELY_FEE_MANAGER: "", NEXT_PUBLIC_ELY_MIGRATION_MANAGER: "", NEXT_PUBLIC_ELY_DEPLOY_BLOCK: "",
          }, "Elysium switched to mainnet.")}>Switch Elysium to mainnet</Btn>
        </div>
      ) : !deployed ? (
        <div className="space-y-3">
          <p className="text-sm text-zinc-300">
            Deploys the LOCKEY contracts from your connected wallet ({TOTAL_STEPS} wallet confirmations, roughly 0.05 HYPE gas in total). That wallet becomes the owner and receives the 0.3% platform fee.
            Fees: creators pick 0–2% royalty per coin + 0.3% LOCKEY · curve 50 → 650 HYPE market cap → Uniswap v4.
          </p>
          {!isConnected ? (
            <Btn onClick={() => connectors[0] && connect({ connector: connectors[0] })}>Connect MetaMask</Btn>
          ) : (
            <Btn disabled={busy || blocked} onClick={runDeploy}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Deploy LOCKEY on Elysium</Btn>
          )}
          {log.length > 0 && <pre className="p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-zinc-300 whitespace-pre-wrap max-h-72 overflow-auto">{log.join("\n")}</pre>}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-emerald-300 flex items-center gap-2"><CheckCircle2 className="w-4 h-4" /> Live. Creators can launch on Elysium from /create.</p>
          <div className="text-xs font-mono text-zinc-400 space-y-0.5">
            <p>factory {e.factory}</p><p>router {e.router}</p><p>fee manager {e.feeManager}</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-zinc-300">Platform fees: <span className="font-mono text-yellow-300">{fees ? Number(formatUnits(fees.total, 18)).toFixed(4) : "…"} HYPE</span></span>
            {!isConnected ? <Btn tone="ghost" onClick={() => connectors[0] && connect({ connector: connectors[0] })}>Connect owner wallet</Btn>
              : <Btn disabled={busy || !fees?.tokens.length} onClick={withdraw}>Withdraw</Btn>}
          </div>
        </div>
      )}
    </Card>
  );
}

function SolanaAdmin({ status, api, saveEnv, setMsg, blocked }: AdminProps) {
  const s = status.solana;
  const sol = useSolWallet();
  const [info, setInfo] = useState<SolAdmin | null>(null);
  const [key, setKey] = useState("");
  const [cluster, setCluster] = useState(s.cluster);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => { try { setInfo(await api("sol/admin/status")); } catch { setInfo(null); } }, [api]);
  useEffect(() => { load(); }, [load]);

  const createConfig = async (tier: number) => {
    if (!sol.address) return;
    setBusy(`tier${tier}`);
    try {
      const prep = await api("sol/admin/config", { wallet: sol.address, tier });
      await sol.wait(await sol.send(prep.tx));
      await api("sol/admin/adopt", { address: prep.address });
      setMsg({ tone: "ok", text: `${tier / 100}% fee config created.` });
      load();
    } catch (e) { setMsg({ tone: "err", text: (e as Error).message }); }
    finally { setBusy(null); }
  };

  const claim = async () => {
    if (!sol.address) return;
    setBusy("claim");
    try {
      const j = await api("sol/admin/claim", { wallet: sol.address });
      for (const tx of j.txs as string[]) await sol.wait(await sol.send(tx));
      setMsg({ tone: "ok", text: "Platform fees claimed to the fee wallet." });
      load();
    } catch (e) { setMsg({ tone: "err", text: (e as Error).message }); }
    finally { setBusy(null); }
  };

  const tiers = [100, 150, 200];
  const feeWallet = info ? Object.values(info.configs || {})[0]?.feeWallet : "";

  return (
    <Card title="Solana">
      <p className="text-sm text-zinc-400">
        Cluster: <span className="font-mono text-white">{s.cluster}</span> · RPC: <span className="font-mono">{s.hasHelius && !s.rpcOverride ? "Helius key" : s.rpcOverride || "public"}</span>
        {info?.error && <span className="block text-rose-300 mt-1">RPC error: {info.error.slice(0, 140)}</span>}
      </p>

      <div className="grid sm:grid-cols-3 gap-2 items-end">
        <label className="text-xs text-zinc-400 sm:col-span-2">Helius API key (free at dashboard.helius.dev) — stays on this computer
          <input value={key} onChange={(e) => setKey(e.target.value.trim())} type="password" placeholder={s.hasHelius ? "•••••• (set) — paste to replace" : "paste key"} className="mt-1 w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white font-mono text-sm" />
        </label>
        <label className="text-xs text-zinc-400">Cluster
          <select value={cluster} onChange={(e) => setCluster(e.target.value)} className="mt-1 w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-sm">
            <option value="devnet">devnet (test)</option>
            <option value="mainnet">mainnet (real SOL)</option>
          </select>
        </label>
      </div>
      <Btn tone="ghost" disabled={blocked || (!key && cluster === s.cluster)} onClick={() => saveEnv({ ...(key ? { HELIUS_API_KEY: key, RPC_URL: "" } : {}), SOLANA_CLUSTER: cluster }, "Solana settings updated.")}>Save Solana settings</Btn>

      <div className="border-t border-zinc-800 pt-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-zinc-300">Fee configs ({s.cluster}). The wallet that creates them receives the platform share{feeWallet ? `: ${feeWallet.slice(0, 4)}…${feeWallet.slice(-4)}` : ""}.</p>
          <SolWalletButton />
        </div>
        <div className="grid grid-cols-3 gap-2">
          {tiers.map((t) => {
            const c = info?.configs?.[String(t)];
            return (
              <div key={t} className="p-3 rounded-lg border border-zinc-800 text-sm space-y-2">
                <p className="font-bold text-white">{t / 100}% fee</p>
                {c ? <p className="text-xs font-mono text-emerald-300 break-all">{c.address.slice(0, 6)}…{c.address.slice(-4)}</p>
                  : <Btn tone="violet" disabled={!sol.address || Boolean(busy) || blocked} onClick={() => createConfig(t)}>{busy === `tier${t}` && <Loader2 className="w-4 h-4 animate-spin" />} Create</Btn>}
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-zinc-300">Unclaimed platform fees: <span className="font-mono text-violet-300">{info ? info.unclaimed.toFixed(4) : "…"} SOL</span> · {info?.coins ?? 0} coins</span>
          <Btn tone="violet" disabled={!sol.address || !info?.unclaimed || Boolean(busy)} onClick={claim}>{busy === "claim" && <Loader2 className="w-4 h-4 animate-spin" />} Claim</Btn>
        </div>
      </div>
    </Card>
  );
}
