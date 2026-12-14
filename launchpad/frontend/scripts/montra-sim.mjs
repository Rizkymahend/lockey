// Simulates a Montra launch (eth_call, nothing is sent) with the exact params LOCKEY builds, on Elysium mainnet.
// Usage: node scripts/montra-sim.mjs [configId=17] [devBuyHype=0.5]
import fs from "node:fs";
import { createPublicClient, http, parseUnits, toHex, zeroHash, parseEther } from "viem";
const abi = JSON.parse(fs.readFileSync("src/config/montra-factory-abi.json", "utf8"));
const client = createPublicClient({ transport: http("https://rpc.elysium.kinetiq.xyz", { retryCount: 4, retryDelay: 1500 }) });
const FACTORY = "0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15";
const configId = BigInt(process.argv[2] ?? 17), devBuy = parseUnits(process.argv[3] ?? "0.5", 18);
const account = "0x000000000000000000000000000000000000bEEF";
const params = {
  name: "Sim Test", symbol: "SIMT",
  metadataURI: "ipfs://bafkreid4qmvceggwnyelbgigdpnwc3p55tz45z4jna347wkruaskephxti",
  profile: { logo: "ipfs://bafkreib4aik2mqupixchdmk74hjtlrq3ah4m5whfv6ur4wn6jwzrc3wld4", description: "simulation", socials: { telegram: "", twitter: "https://x.com/lockey", discord: "", website: "", extra: "" } },
  configId, supply: 0n, salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
  feeRecipients: [], feeShares: [], firstBuyAmount: devBuy, firstBuyMinOut: 0n,
  permit: { deadline: 0n, v: 0, r: zeroHash, s: zeroHash },
};
const code = "lockey";
const suffix = "0x" + Buffer.from(code).toString("hex") + code.length.toString(16).padStart(2, "0") + "00" + "8021".repeat(8);
const { result } = await client.simulateContract({
  address: FACTORY, abi, functionName: "launch", args: [params], account, value: devBuy, dataSuffix: suffix,
  stateOverride: [{ address: account, balance: parseEther("10") }],
});
console.log("OK config", configId, "dev buy", devBuy.toString(), "→ token", result[0], "pool", result[1]);
