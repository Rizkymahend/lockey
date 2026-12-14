"use client";

import { useCallback, useEffect, useState } from "react";
import { ChainBoard, type BoardCoin } from "@/components/ChainBoard";

type SolCoin = { mint: string; name: string; symbol: string; image: string; mcapSol: number; progress: number; graduated: boolean; created: number };

export default function SolanaBoardPage() {
  const [coins, setCoins] = useState<BoardCoin[]>([]);
  const [usd, setUsd] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [cluster, setCluster] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [board, cfg] = await Promise.all([
        fetch("/api/sol/board").then((r) => r.json()),
        fetch("/api/sol/config").then((r) => r.json()),
      ]);
      if (board.error) throw new Error(board.error);
      setCluster(cfg.cluster || "");
      setNotice(cfg.live ? null : "Solana launching opens after the LOCKEY fee configs are created.");
      setUsd(board.solUsd || 0);
      setCoins((board.coins as SolCoin[]).map((c) => ({
        id: c.mint, name: c.name, symbol: c.symbol, image: c.image ? (c.image.startsWith("http") ? c.image : `ipfs://${c.image}`) : "",
        marketCap: c.mcapSol, progress: c.progress, graduated: c.graduated, createdAt: c.created,
      })));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <ChainBoard
      chain="solana"
      title="Solana Launches"
      subtitle="Coins launched with LOCKEY on Solana (Meteora Dynamic Bonding Curve). At graduation all liquidity moves to a Meteora DAMM v2 pool and is locked forever."
      unit="SOL"
      usd={cluster === "devnet" ? 0 : usd}
      coins={coins}
      loading={loading}
      notice={notice}
      badge={cluster === "devnet" ? "DEVNET" : undefined}
      onRefresh={load}
    />
  );
}
