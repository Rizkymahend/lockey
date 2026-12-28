import { defineChain, parseAbi, parseUnits, type Address } from "viem";

/** Ink mainnet. Launches here go through Hookit (hookit.fun): one factory call makes the token and its Uniswap v4 pool. */
export const inkChain = defineChain({
  id: 57073,
  name: "Ink",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-gel.inkonchain.com", "https://rpc-qnd.inkonchain.com"] } },
  blockExplorers: { default: { name: "Ink Explorer", url: "https://explorer.inkonchain.com" } },
  testnet: false,
});

export const HOOKIT_FACTORY = "0x8098eD381d8145682618Eb2de779dB0d06d4050a" as Address; // LaunchFactoryV3
export const HOOKIT_MAX_LAUNCH_FEE = parseUnits("0.005", 18); // refuse to sign above this, whatever the API says

export const HOOKIT_FACTORY_ABI = parseAbi([
  "struct Market { address quote; uint16 bps; }",
  "struct LaunchParams { string name; string symbol; string metadataURI; uint256 totalSupply; Market[] markets; int24 tickSpacing; uint32 hookId; bytes hookConfig; uint256 devBuyQuoteIn; uint256 minDevBuyTokensOut; }",
  "function launch(LaunchParams p) payable returns (uint256 launchId, address token, bytes32 poolId)",
  "function launchFee() view returns (uint256)",
  "function mcapQuoteFor(address quote) view returns (uint256)",
  "function quoteUsdX18(address quote) view returns (uint256)",
  "event TokenLaunched(uint256 indexed launchId, address indexed token, address indexed creator, bytes32 poolId, address hook, uint32 hookId, uint8 marketCount, bytes32 configHash)",
]);

/** Hookit's own presets (GET /api/agents/catalog, read 26 Dec 2026). All open with a 90% snipe tax that fades over 30 s, and anti-MEV. */
export const HOOKIT_PRESETS = [
  { id: "clean", label: "Clean", fee: "1%", what: "Plain coin. 1% swap fee, protected opening, nothing else." },
  { id: "dev", label: "Dev Fee", fee: "3–5%", what: "You choose 2%, 3% or 4% of every swap, all of it to your wallet. Hookit's 1% base fee comes on top." },
  { id: "community", label: "Community", fee: "4%", what: "3% of every swap is airdropped to holders each hour. One swap can move at most 1% of supply." },
  { id: "deflationary", label: "Deflationary", fee: "4%", what: "3% of every swap: half burns the coin, half becomes permanent liquidity." },
  { id: "floor", label: "Floor", fee: "4%", what: "3% of every swap backs a floor price that holders can redeem at." },
  { id: "builder", label: "Builder", fee: "3%", what: "2% of every swap goes to you on top of your base share, vested over 90 days." },
  { id: "dynamic", label: "Dynamic", fee: "1–4%", what: "Big trades pay up to 4%. The extra becomes permanent liquidity." },
] as const;
export type HookitPreset = (typeof HOOKIT_PRESETS)[number]["id"];
/** Dev Fee: a hook tax paid 100% to the launching wallet, on top of the creator's 0.6% share of the 1% base fee. */
export const DEV_FEES = [2, 3, 4] as const;
export type DevFee = (typeof DEV_FEES)[number];
export const isDevFee = (v: unknown): v is DevFee => DEV_FEES.some((f) => f === v);
export const HOOKIT_BASE_FEE = 1; // % of every swap
export const HOOKIT_BASE_CREATOR_SHARE = 0.6; // % of every swap, the creator's part of the base fee

export const isHookitPreset = (v: unknown): v is HookitPreset => HOOKIT_PRESETS.some((p) => p.id === v);
