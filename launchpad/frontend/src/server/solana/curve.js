// The LOCKEY Solana curve (Meteora DBC): one config per fee tier, shared by every coin launched here.
// All numbers are set once, when the admin creates the config on-chain. A change needs a new config.
import {
  buildCurveWithMarketCap, TokenType, TokenDecimal, TokenAuthorityOption, BaseFeeMode, CollectFeeMode,
  MigrationOption, MigrationFeeOption, MigratedCollectFeeMode, DammV2DynamicFeeMode, ActivationType,
  PROTOCOL_FEE_PERCENT,
} from "@meteora-ag/dynamic-bonding-curve-sdk";

export const CURVE_DEFAULTS = {
  feeBps: 100, // total trading fee on the curve (1%)
  creatorSharePct: 38, // creator's share of what is left after Meteora's protocol cut
  initialMarketCapSol: 30, // market cap (in SOL) of a fresh coin
  migrationMarketCapSol: 400, // market cap (in SOL) when the coin graduates to a Meteora DAMM v2 pool
  migratedPoolFeeBps: 100, // fee of the graduated pool (goes to the locked LP: half platform, half creator)
  supply: 1_000_000_000,
};

// Fee tiers the creator picks from at launch. Each tier is its own on-chain config (same curve, different fee).
// The platform keeps ~0.5% in every tier; the creator gets the rest after Meteora's 20% protocol cut.
export const TIERS = [
  { feeBps: 100, creatorSharePct: 38 }, // 1%   -> creator 0.304%, platform 0.496%
  { feeBps: 150, creatorSharePct: 58 }, // 1.5% -> creator 0.696%, platform 0.504%
  { feeBps: 200, creatorSharePct: 69 }, // 2%   -> creator 1.104%, platform 0.496%
];
export const tierOf = (feeBps) => TIERS.find((t) => t.feeBps === Number(feeBps)) || null;
export const tierCurve = (base, feeBps) => ({ ...CURVE_DEFAULTS, ...base, ...tierOf(feeBps) });

// What each side actually gets per trade, in % of the trade.
export function feeSplit(c = CURVE_DEFAULTS) {
  const total = c.feeBps / 100;
  const protocol = (total * PROTOCOL_FEE_PERCENT) / 100;
  const rest = total - protocol;
  const creator = (rest * c.creatorSharePct) / 100;
  return { total, protocol: round(protocol), creator: round(creator), platform: round(rest - creator) };
}
const round = (x) => Math.round(x * 10000) / 10000;

export function curveParams(c = CURVE_DEFAULTS) {
  return buildCurveWithMarketCap({
    token: {
      tokenType: TokenType.SPLToken, // classic SPL token: works in every wallet and DEX
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: 9, // SOL
      tokenAuthorityOption: TokenAuthorityOption.Immutable, // nobody can mint more or change the metadata
      totalTokenSupply: c.supply,
      leftover: 0,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
        feeSchedulerParam: { startingFeeBps: c.feeBps, endingFeeBps: c.feeBps, numberOfPeriod: 0, totalDuration: 0 },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: CollectFeeMode.QuoteToken, // fees are taken in SOL
      creatorTradingFeePercentage: c.creatorSharePct,
      poolCreationFee: 0, // launching is free; the creator only pays Solana rent
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.Customizable,
      migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
      migratedPoolFee: { collectFeeMode: MigratedCollectFeeMode.QuoteToken, dynamicFee: DammV2DynamicFeeMode.Disabled, poolFeeBps: c.migratedPoolFeeBps },
    },
    // all liquidity is locked forever at graduation (no rug); the locked positions still earn pool fees
    liquidityDistribution: {
      partnerPermanentLockedLiquidityPercentage: 50,
      partnerLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: 50,
      creatorLiquidityPercentage: 0,
    },
    lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
    activationType: ActivationType.Timestamp,
    initialMarketCap: c.initialMarketCapSol,
    migrationMarketCap: c.migrationMarketCapSol,
  });
}
