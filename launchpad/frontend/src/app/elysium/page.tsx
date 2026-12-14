"use client";

import { useCallback, useEffect, useState } from "react";
import { ChainBoard, type BoardCoin } from "@/components/ChainBoard";

type ElyToken = { token: string; name: string; symbol: string; image: string; marketCap: number; progress: number; status: string; createdAt: number };

export default function ElysiumBoardPage() {
  const [coins, setCoins] = useState<BoardCoin[]>([]);
  const [usd, setUsd] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch("/api/ely/tokens").then((r) => r.json());
      if (j.error) throw new Error(j.error);
      setNotice(j.live ? null : "LOCKEY on Elysium is not deployed yet. Launching opens as soon as the contracts are live.");
      setUsd(j.hypeUsd || 0);
      setCoins((j.tokens as ElyToken[]).map((t) => ({
        id: t.token, name: t.name, symbol: t.symbol, image: t.image, marketCap: t.marketCap,
        progress: t.progress, graduated: t.status !== "bonding", createdAt: t.createdAt,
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
      chain="elysium"
      title="Elysium Launches"
      subtitle="Coins launched with LOCKEY on Elysium. Trade with HYPE on the bonding curve; at 650 HYPE market cap liquidity moves to Uniswap v4 and is locked forever."
      unit="HYPE"
      usd={usd}
      coins={coins}
      loading={loading}
      notice={notice}
      onRefresh={load}
    />
  );
}
