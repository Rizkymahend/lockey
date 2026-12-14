"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount, useBalance, usePublicClient, useReadContract, useWalletClient } from "wagmi";
import { formatUnits, maxUint160, maxUint256, parseAbi, parseUnits } from "viem";
import { ShieldCheck, ExternalLink, Globe, MessageSquare, Send, Loader2, AlertCircle } from "lucide-react";
import { PONS_TOKEN_ABI, ERC20_ABI } from "@/config/abis";
import { NATIVE, PERMIT2_ABI, PONS_V3, PONS_V3_FACTORY_ABI, PONS_V3_HOOK_ABI, V4_QUOTER_ABI, v3PoolKey, v3SwapCalldata } from "@/config/ponsV3";
import { useToast } from "@/components/Toast";
import { useEthPrice, formatUsd } from "@/hooks/useEthPrice";
import { logoDisplayUrl } from "@/lib/logo";

const STATE_VIEW = "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b";
const STATE_VIEW_ABI = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);
const SUPPLY = 1_000_000_000; // every v3 launch mints 1B tokens
const SLIPPAGE_BPS = 1500n;
const DEADLINE_SECONDS = 300n;
const PERMIT2_EXPIRY_SECONDS = 30 * 24 * 3600;
const QUOTE_DEBOUNCE_MS = 300;

/** Token page for a Pons v3 launch: no curve, trades on its own Uniswap v4 pool through the UniversalRouter. */
export function V3TokenView({ tokenAddress }: { tokenAddress: `0x${string}` }) {
  const toast = useToast();
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const ethPriceUsd = useEthPrice();
  const [tab, setTab] = useState<"buy" | "sell">("buy");
  const [amountInput, setAmountInput] = useState("");
  const [quoteOut, setQuoteOut] = useState<bigint | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const { data: launch } = useReadContract({ address: PONS_V3.factory, abi: PONS_V3_FACTORY_ABI, functionName: "getLaunchedToken", args: [tokenAddress] });
  const { data: hook } = useReadContract({ address: PONS_V3.factory, abi: PONS_V3_FACTORY_ABI, functionName: "hookOf", args: [tokenAddress] });
  const { data: tokenName } = useReadContract({ address: tokenAddress, abi: PONS_TOKEN_ABI, functionName: "name" });
  const { data: tokenSymbol } = useReadContract({ address: tokenAddress, abi: PONS_TOKEN_ABI, functionName: "symbol" });
  const { data: tokenInfo } = useReadContract({ address: tokenAddress, abi: PONS_TOKEN_ABI, functionName: "getTokenInfo" });
  const { data: ethBalance, refetch: refetchEth } = useBalance({ address });
  const { data: tokenBalance, refetch: refetchToken } = useReadContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const pool = useMemo(() => {
    if (!launch?.exists || !hook) return null;
    return v3PoolKey(tokenAddress, launch.pairToken, launch.poolFee, launch.tickSpacing, hook);
  }, [launch, hook, tokenAddress]);

  const { data: record } = useReadContract({ address: hook, abi: PONS_V3_HOOK_ABI, functionName: "launches", args: pool ? [pool.poolId] : undefined, query: { enabled: !!pool } });
  const { data: snipeTaxBps } = useReadContract({
    address: hook,
    abi: PONS_V3_HOOK_ABI,
    functionName: "currentSnipeTaxBps",
    args: pool ? [pool.poolId, pool.buyZeroForOne] : undefined,
    query: { enabled: !!pool, refetchInterval: 1000 },
  });
  const { data: slot0 } = useReadContract({ address: STATE_VIEW, abi: STATE_VIEW_ABI, functionName: "getSlot0", args: pool ? [pool.poolId] : undefined, query: { enabled: !!pool, refetchInterval: 3000 } });

  // sqrtPriceX96 is currency1 per currency0; on an ETH pair the token is currency1, so the token price is the inverse
  const priceEth = useMemo(() => {
    if (!slot0 || !pool || slot0[0] === 0n) return 0;
    const ratio = (Number(slot0[0]) / 2 ** 96) ** 2;
    return pool.buyZeroForOne ? 1 / ratio : ratio;
  }, [slot0, pool]);

  const parsedAmount = useMemo(() => {
    try {
      return amountInput && Number(amountInput) > 0 ? parseUnits(amountInput, 18) : 0n;
    } catch {
      return 0n;
    }
  }, [amountInput]);

  // The v4 Quoter runs the real swap, so the quote already includes the hook fee, creator tax and any snipe tax
  useEffect(() => {
    setQuoteOut(null);
    setQuoteError(null);
    if (!pool || !publicClient || parsedAmount === 0n) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { result } = await publicClient.simulateContract({
          address: PONS_V3.quoter,
          abi: V4_QUOTER_ABI,
          functionName: "quoteExactInputSingle",
          args: [{ poolKey: pool.key, zeroForOne: tab === "buy" ? pool.buyZeroForOne : !pool.buyZeroForOne, exactAmount: parsedAmount, hookData: "0x" }],
        });
        if (!cancelled) setQuoteOut(result[0]);
      } catch {
        if (!cancelled) setQuoteError("No quote for this amount (the pool cannot fill it).");
      }
    }, QUOTE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pool, publicClient, parsedAmount, tab]);

  /** Selling goes through Permit2: token -> Permit2 approve, then Permit2 -> router allowance. Sends what is missing. */
  async function ensureSellApproval(amount: bigint) {
    if (!publicClient || !walletClient || !address) throw new Error("Connect your wallet first.");
    const erc20Allowance = await publicClient.readContract({ address: tokenAddress, abi: ERC20_ABI, functionName: "allowance", args: [address, PONS_V3.permit2] });
    if (erc20Allowance < amount) {
      setBusy("Approving token for Permit2...");
      const hash = await walletClient.writeContract({ address: tokenAddress, abi: ERC20_ABI, functionName: "approve", args: [PONS_V3.permit2, maxUint256] });
      await publicClient.waitForTransactionReceipt({ hash });
    }
    const [permitted, expiration] = await publicClient.readContract({ address: PONS_V3.permit2, abi: PERMIT2_ABI, functionName: "allowance", args: [address, tokenAddress, PONS_V3.universalRouter] });
    const now = Math.floor(Date.now() / 1000);
    if (permitted < amount || expiration <= now + 60) {
      setBusy("Allowing the Uniswap router via Permit2...");
      const hash = await walletClient.writeContract({ address: PONS_V3.permit2, abi: PERMIT2_ABI, functionName: "approve", args: [tokenAddress, PONS_V3.universalRouter, maxUint160, now + PERMIT2_EXPIRY_SECONDS] });
      await publicClient.waitForTransactionReceipt({ hash });
    }
  }

  async function handleTrade() {
    if (!pool || !publicClient || !walletClient || quoteOut === null || parsedAmount === 0n) return;
    try {
      const buying = tab === "buy";
      if (!buying) await ensureSellApproval(parsedAmount);
      setBusy(buying ? "Confirm the buy in your wallet..." : "Confirm the sell in your wallet...");
      const minOut = (quoteOut * (10000n - SLIPPAGE_BPS)) / 10000n;
      const { timestamp } = await publicClient.getBlock();
      const zeroForOne = buying ? pool.buyZeroForOne : !pool.buyZeroForOne;
      const hash = await walletClient.sendTransaction({
        to: PONS_V3.universalRouter,
        data: v3SwapCalldata(pool.key, zeroForOne, parsedAmount, minOut, timestamp + DEADLINE_SECONDS),
        value: buying && launch!.pairToken === NATIVE ? parsedAmount : 0n,
      });
      setBusy("Waiting for confirmation...");
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The swap reverted (price moved past the 15% slippage limit). Try again.");
      toast.success(buying ? "Buy confirmed" : "Sell confirmed", `${formatUnits(parsedAmount, 18)} ${buying ? "ETH" : tokenSymbol ?? "tokens"} swapped`, hash);
      setAmountInput("");
      refetchEth();
      refetchToken();
    } catch (err: unknown) {
      const msg = err instanceof Error ? (err as { shortMessage?: string }).shortMessage || err.message : "Trade failed.";
      toast.error("Trade failed", msg.split("\n")[0]);
    } finally {
      setBusy(null);
    }
  }

  if (launch && !launch.exists) return null;

  const resolvedLogo = logoDisplayUrl(tokenInfo?.[1] || "");
  const description = tokenInfo?.[2] || "A community launch on Robinhood Chain powered by Pons v3.";
  const socials = tokenInfo?.[3];
  const creatorTax = record ? Number(record[6]) / 100 : null;
  const hookFee = record ? Number(record[9]) / 100 : null;
  const snipeTax = snipeTaxBps !== undefined ? Number(snipeTaxBps) / 100 : 0;
  const marketCapEth = priceEth * SUPPLY;
  const unitIn = tab === "buy" ? "ETH" : tokenSymbol ?? "TOKEN";
  const unitOut = tab === "buy" ? tokenSymbol ?? "TOKEN" : "ETH";
  const available = tab === "buy" ? ethBalance?.value : (tokenBalance as bigint | undefined);
  const notEnough = available !== undefined && parsedAmount > available;

  return (
    <div className="max-w-6xl mx-auto space-y-8 pb-20">
      <div className="p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 bg-[#121318] border border-zinc-800 rounded-2xl">
        <div className="flex items-center space-x-5">
          <div className="w-20 h-20 rounded-xl overflow-hidden bg-zinc-900 border border-yellow-500/40 shrink-0 flex items-center justify-center p-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {resolvedLogo && <img src={resolvedLogo} alt={tokenName || "Token"} className="w-full h-full object-cover rounded-lg" />}
          </div>
          <div className="space-y-1">
            <div className="flex items-center space-x-3 flex-wrap gap-y-1">
              <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">{tokenName || "Loading..."}</h1>
              <span className="px-2.5 py-0.5 rounded-md bg-yellow-400/10 text-yellow-400 font-mono text-xs font-bold uppercase border border-yellow-400/30">${tokenSymbol || "..."}</span>
              <span className="px-2.5 py-1 rounded-md text-xs font-bold bg-purple-500/20 text-purple-300 border border-purple-500/40 flex items-center space-x-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Pons v3 · Uniswap v4 Pool</span>
              </span>
            </div>
            <p className="text-sm text-slate-300 max-w-xl line-clamp-2 leading-relaxed">{description}</p>
            <div className="flex items-center space-x-3 pt-1 text-slate-400 text-sm font-bold">
              {socials?.website && (
                <a href={socials.website} target="_blank" rel="noopener noreferrer" className="hover:text-sky-300 transition flex items-center space-x-1">
                  <Globe className="w-4 h-4" />
                  <span>Web</span>
                </a>
              )}
              {socials?.twitter && (
                <a href={socials.twitter.startsWith("http") ? socials.twitter : `https://x.com/${socials.twitter}`} target="_blank" rel="noopener noreferrer" className="hover:text-sky-300 transition">
                  𝕏 Twitter
                </a>
              )}
              {socials?.telegram && (
                <a href={socials.telegram.startsWith("http") ? socials.telegram : `https://t.me/${socials.telegram}`} target="_blank" rel="noopener noreferrer" className="hover:text-sky-300 transition flex items-center space-x-1">
                  <Send className="w-4 h-4" />
                  <span>Telegram</span>
                </a>
              )}
              {socials?.discord && (
                <a href={socials.discord} target="_blank" rel="noopener noreferrer" className="hover:text-sky-300 transition flex items-center space-x-1">
                  <MessageSquare className="w-4 h-4" />
                  <span>Discord</span>
                </a>
              )}
              <a href={`https://robinhoodchain.blockscout.com/address/${tokenAddress}`} target="_blank" rel="noopener noreferrer" className="hover:text-sky-300 transition flex items-center space-x-1">
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Explorer</span>
              </a>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-right">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider block">Price</span>
            <span className="font-mono text-sm sm:text-base font-bold text-white block">{priceEth ? formatUsd(priceEth * ethPriceUsd) : "—"}</span>
            <span className="text-[10px] font-mono text-slate-400 block">{priceEth ? `${priceEth.toExponential(3)} ETH` : "—"}</span>
          </div>
          <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-right">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider block">Market Cap</span>
            <span className="font-mono text-sm sm:text-base font-bold text-emerald-400 block">{marketCapEth ? formatUsd(marketCapEth * ethPriceUsd) : "—"}</span>
            <span className="text-[10px] font-mono text-emerald-300/80 block">{marketCapEth ? `${marketCapEth.toFixed(3)} ETH` : "—"}</span>
          </div>
          <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-right">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider block">Fees per trade</span>
            <span className="font-mono text-sm sm:text-base font-bold text-white block">{hookFee !== null && creatorTax !== null ? `${(hookFee + creatorTax).toFixed(2)}%` : "—"}</span>
            <span className="text-[10px] font-mono text-slate-400 block">{hookFee !== null ? `${hookFee}% Pons + ${creatorTax}% creator` : ""}</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 p-6 bg-[#121318] border border-zinc-800 rounded-2xl space-y-3 text-sm text-zinc-300">
          <h2 className="text-lg font-bold text-white">How this token trades</h2>
          <p>Pons v3 launched this token straight into its own Uniswap v4 pool. The whole 1B supply sits in one position owned by the Pons locker, which has no withdraw function, so nobody can pull the liquidity.</p>
          <p>There is no bonding curve and no graduation. Every buy and sell swaps in the pool. The launch price is a floor: sells only fill against ETH that buyers put in.</p>
          <p className="text-zinc-400">Pool id <span className="font-mono text-xs break-all">{pool?.poolId ?? "…"}</span></p>
        </div>

        <div className="p-6 bg-[#121318] border border-zinc-800 rounded-2xl space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(["buy", "sell"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => { setTab(t); setAmountInput(""); }}
                className={`py-2 rounded-lg font-bold text-sm border transition ${tab === t ? (t === "buy" ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/50" : "bg-rose-500/20 text-rose-300 border-rose-500/50") : "border-zinc-800 text-zinc-400"}`}
              >
                {t === "buy" ? "Buy" : "Sell"}
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs text-zinc-400">
              <span>Amount ({unitIn})</span>
              <button
                type="button"
                className="hover:text-yellow-300"
                onClick={() => available !== undefined && setAmountInput(formatUnits(tab === "sell" ? available : available > parseUnits("0.001", 18) ? available - parseUnits("0.001", 18) : 0n, 18))}
              >
                Balance: {available !== undefined ? Number(formatUnits(available, 18)).toLocaleString(undefined, { maximumFractionDigits: 6 }) : "—"}
              </button>
            </div>
            <input
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="0.0"
              inputMode="decimal"
              className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 font-mono text-white focus:border-yellow-400 outline-none"
            />
          </div>

          <div className="text-xs text-zinc-400 space-y-1">
            <div className="flex justify-between">
              <span>You receive (est.)</span>
              <span className="font-mono text-white">{quoteOut !== null ? `${Number(formatUnits(quoteOut, 18)).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${unitOut}` : "—"}</span>
            </div>
            <div className="flex justify-between">
              <span>Minimum (15% slippage)</span>
              <span className="font-mono">{quoteOut !== null ? Number(formatUnits((quoteOut * (10000n - SLIPPAGE_BPS)) / 10000n, 18)).toLocaleString(undefined, { maximumFractionDigits: 6 }) : "—"}</span>
            </div>
            {tab === "buy" && snipeTax > 0 && (
              <div className="flex items-center space-x-1 text-amber-300">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>Opening snipe tax {snipeTax.toFixed(2)}% (gone 3 s after launch)</span>
              </div>
            )}
            {quoteError && <div className="text-rose-300">{quoteError}</div>}
          </div>

          <button
            type="button"
            onClick={handleTrade}
            disabled={!isConnected || !!busy || quoteOut === null || notEnough}
            className="w-full py-3 rounded-lg font-bold bg-yellow-400 text-black disabled:opacity-40 flex items-center justify-center space-x-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{!isConnected ? "Connect wallet" : busy ?? (notEnough ? "Not enough balance" : tab === "buy" ? `Buy $${tokenSymbol ?? ""}` : `Sell $${tokenSymbol ?? ""}`)}</span>
          </button>
          {tab === "sell" && <p className="text-[11px] text-zinc-500">The first sell asks for two approvals (token to Permit2, then Permit2 to the Uniswap router).</p>}
        </div>
      </div>
    </div>
  );
}
