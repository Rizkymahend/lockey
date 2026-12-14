// Montra's HYPE launch menu as read from its factory on 13 Nov 2026 (rows 0–39): five fee tiers for each
// anti-snipe window, id = tierIndex + 5 × windowIndex. Used so the create form never waits on the RPC;
// /api/montra re-reads the live menu and the launch uses the live row ids.
export type MontraRow = { id: number; feePct: number; creatorPct: number; creatorPctLater: number; antiSnipeSec: number };

const TIERS = [
  { feePct: 1, lp: 0.1 },
  { feePct: 2, lp: 0.3 },
  { feePct: 3, lp: 0.5 },
  { feePct: 5, lp: 1 },
  { feePct: 10, lp: 1 },
];
const WINDOWS = [0, 5, 10, 30, 60, 300, 900, 1800];
const PROTOCOL_PCT = 0.4;
const round = (x: number) => Math.round(x * 100) / 100;

export const MONTRA_FALLBACK_ROWS: MontraRow[] = WINDOWS.flatMap((antiSnipeSec, w) =>
  TIERS.map((t, i) => ({
    id: i + TIERS.length * w,
    feePct: t.feePct,
    creatorPct: round(t.feePct - PROTOCOL_PCT),
    creatorPctLater: round(t.feePct - PROTOCOL_PCT - t.lp),
    antiSnipeSec,
  }))
);
