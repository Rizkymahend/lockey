import { encodeAbiParameters, encodeFunctionData, keccak256, parseAbi } from "viem";

/**
 * Pons v3 on Robinhood Chain: no bonding curve. One launch call makes the token and its own Uniswap v4 pool with the
 * whole supply locked; trades go through Uniswap's UniversalRouter, and the Pons hook takes its fee on the ETH side.
 * Reference: https://docs.ponsfamily.com/v3 (fork-tested buy + sell round trip on 2026-12-03).
 */
export const PONS_V3 = {
  factory: "0x134216dE473810945cD63d6c874e7a5c42E64ced",
  feeEscrow: "0xBb7CfC31ce0f041D8C63C6A21d8C1076e29EE95C",
  buybackVault: "0x18CDfF81E5Ae2a3ea6833F4B67450C6fDCe6E980",
  quoter: "0xe202BB8dd524eE9C5E679e5B5809f7A373a982Ef",
  universalRouter: "0x8876789976dEcBfCbBbe364623C63652db8C0904",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
} as const;

export const NATIVE = "0x0000000000000000000000000000000000000000" as const;

export const PONS_V3_FACTORY_ABI = parseAbi([
  "struct Socials { string twitter; string telegram; string discord; string website; string farcaster; }",
  "struct TokenParams { string name; string symbol; string logo; string description; Socials socials; address creatorFeeRecipient; uint16 creatorTaxBps; bool buybackEnabled; bytes32 expectedEconomics; bytes32 salt; }",
  "struct LaunchedToken { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint256 sweptAt; bool exists; }",
  "function launchTokenInstant(TokenParams params, uint256 launchConfigId, address pairToken, uint256 devBuyQuote, uint256 minDevBuyOut) payable returns (address token, uint256 positionId)",
  "function previewLaunchEconomics(uint256 launchConfigId, address pairToken) view returns (bytes32)",
  "function launchFee() view returns (uint256)",
  "function launchEnabled() view returns (bool)",
  "function getLaunchedToken(address token) view returns (LaunchedToken)",
  "function hookOf(address token) view returns (address)",
  // Creator fee recipient only: turns buyback & burn on or off for a launched token
  "function setBuybackEnabled(address token, bool enabled)",
  "event TokenLaunchedInstant(address indexed token, address indexed deployer, address indexed pairToken, uint256 launchConfigId, uint256 positionId, int24 startTick)",
]);

export const PONS_V3_HOOK_ABI = parseAbi([
  "function launches(bytes32 poolId) view returns (bool registered, bool memecoinIsCurrency0, address memecoin, address quoteToken, address creator, address buybackCreatorRecipient, uint16 creatorTaxBps, uint16 protocolFeeShareBps, uint16 buybackBurnBps, uint16 hookFeeBps, uint16 maxInternalPriceImpactBps, bool buybackEnabled, uint64 buybackVestingSeconds)",
  "function currentSnipeTaxBps(bytes32 poolId, bool zeroForOne) view returns (uint256)",
  "function pendingFees(bytes32 poolId, address currency) view returns (uint256)",
  "function pendingCreatorTax(bytes32 poolId, address currency) view returns (uint256)",
]);

export const PONS_V3_ESCROW_ABI = parseAbi([
  "function balanceOf(address recipient) view returns (uint256)",
  "function balanceOfToken(address recipient, address token) view returns (uint256)",
  "function claim()",
  "function claimToken(address token)",
]);

export const V4_QUOTER_ABI = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

export const PERMIT2_ABI = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

const ROUTER_ABI = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

export type PoolKey = { currency0: `0x${string}`; currency1: `0x${string}`; fee: number; tickSpacing: number; hooks: `0x${string}` };

/** Pool key + id of a v3 launch, rebuilt from the factory record and hookOf (the factory does not store them). */
export function v3PoolKey(token: `0x${string}`, pairToken: `0x${string}`, poolFee: number, tickSpacing: number, hook: `0x${string}`) {
  const pairFirst = BigInt(pairToken) < BigInt(token);
  const key: PoolKey = {
    currency0: pairFirst ? pairToken : token,
    currency1: pairFirst ? token : pairToken,
    fee: poolFee,
    tickSpacing,
    hooks: hook,
  };
  const poolId = keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]
    )
  );
  return { key, poolId, buyZeroForOne: pairFirst };
}

const POOL_KEY_TUPLE = {
  type: "tuple",
  components: [
    { name: "currency0", type: "address" },
    { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
  ],
} as const;

/** UniversalRouter calldata for one exact-input swap: V4_SWAP with SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL. */
export function v3SwapCalldata(key: PoolKey, zeroForOne: boolean, amountIn: bigint, minOut: bigint, deadline: bigint) {
  const swap = encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { ...POOL_KEY_TUPLE, name: "poolKey" },
          { name: "zeroForOne", type: "bool" },
          { name: "amountIn", type: "uint128" },
          { name: "amountOutMinimum", type: "uint128" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, hookData: "0x" }]
  );
  const [currencyIn, currencyOut] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const settle = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [currencyIn, amountIn]);
  const take = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [currencyOut, minOut]);
  const input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], ["0x060c0f", [swap, settle, take]]);
  return encodeFunctionData({ abi: ROUTER_ABI, functionName: "execute", args: ["0x10", [input], deadline] });
}
