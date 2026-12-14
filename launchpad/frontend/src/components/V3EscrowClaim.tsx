"use client";

import { useEffect, useState } from "react";
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { formatUnits } from "viem";
import { Coins, Loader2 } from "lucide-react";
import { PONS_V3, PONS_V3_ESCROW_ABI } from "@/config/ponsV3";
import { useToast } from "@/components/Toast";

/**
 * Creator fees from Pons v3 tokens. v3 has its own escrow, and only the Pons sweep relay can sweep a v3 pool,
 * so there is no sweep step here: once a sweep credits the escrow, the creator claims.
 */
export function V3EscrowClaim() {
  const toast = useToast();
  const { address, isConnected } = useAccount();
  const [claiming, setClaiming] = useState(false);

  const { data: claimable, refetch } = useReadContract({
    address: PONS_V3.feeEscrow,
    abi: PONS_V3_ESCROW_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address, refetchInterval: 10000 },
  });
  const { writeContractAsync, data: txHash } = useWriteContract();
  const { isSuccess, isError } = useWaitForTransactionReceipt({ hash: txHash });

  useEffect(() => {
    if (!txHash || (!isSuccess && !isError)) return;
    if (isSuccess) toast.success("Pons v3 Royalties Claimed!", "The ETH is in your wallet.", txHash);
    else toast.error("Claim Failed", "The claim transaction reverted.");
    setClaiming(false);
    refetch();
  }, [isSuccess, isError, txHash, toast, refetch]);

  const handleClaim = async () => {
    setClaiming(true);
    try {
      await writeContractAsync({ address: PONS_V3.feeEscrow, abi: PONS_V3_ESCROW_ABI, functionName: "claim" });
    } catch (e) {
      toast.error("Claim Failed", e instanceof Error ? e.message.split("\n")[0] : "Claim failed.");
      setClaiming(false);
    }
  };

  const amount = claimable ?? 0n;
  return (
    <div className="p-6 sm:p-8 space-y-4 bg-[#121318] border border-zinc-800 rounded-2xl shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
        <div className="space-y-1">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider block">Pons v3 · Claimable in v3 Fee Escrow</span>
          <div className="text-3xl sm:text-4xl font-bold font-mono text-white flex items-center space-x-3">
            <Coins className="w-8 h-8 text-yellow-400" />
            <span>{Number(formatUnits(amount, 18)).toFixed(6)} ETH</span>
          </div>
          <p className="text-xs text-zinc-400">
            Fees from your v3 tokens. Pons sweeps v3 pools itself (creators can&apos;t), then the ETH shows up here to claim.
          </p>
        </div>
        <button
          onClick={handleClaim}
          disabled={!isConnected || amount === 0n || claiming}
          className="py-3 px-7 rounded-lg bg-yellow-400 hover:bg-yellow-300 text-black font-bold text-base flex items-center justify-center space-x-2 disabled:opacity-40 disabled:cursor-not-allowed shrink-0 transition-colors"
        >
          {claiming ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin text-black" />
              <span>Claiming ETH...</span>
            </>
          ) : (
            <span>Claim v3 Royalties</span>
          )}
        </button>
      </div>
      <div className="text-xs font-mono text-zinc-500 truncate">v3 Escrow: {PONS_V3.feeEscrow}</div>
    </div>
  );
}
