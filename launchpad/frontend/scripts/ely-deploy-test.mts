// Runs the admin deploy wizard's plan (src/lib/elyDeploy.ts) against a local anvil fork of Elysium mainnet,
// including one interrupted run that must resume. Usage: npx tsx scripts/ely-deploy-test.mts http://127.0.0.1:8546
import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deployLockey, type DeployState } from "../src/lib/elyDeploy.ts";

const RPC = process.argv[2] || "http://127.0.0.1:8546";
// anvil test account #3 (public, local fork only)
const account = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const client = createPublicClient({ transport: http(RPC) });
const wallet = createWalletClient({ account, transport: http(RPC) });
const chainId = await client.getChainId();
if (chainId !== 99901) throw new Error("not an Elysium fork");

let saved: DeployState | null = null;
let sends = 0;
const ctx = (failAt?: number) => ({
  account: account.address as Address,
  client: client as never,
  async send(tx: { to?: Address; data: `0x${string}`; label: string }) {
    sends++;
    if (failAt && sends === failAt) throw new Error(`simulated wallet rejection at "${tx.label}"`);
    const hash = await wallet.sendTransaction({ to: tx.to ?? null, data: tx.data, chain: null } as never);
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${tx.label} reverted`);
    return r;
  },
  save: (s: DeployState) => { saved = s; },
  log: (m: string) => console.log(m),
});

try { await deployLockey(ctx(5), null); } catch (e) { console.log("first run stopped:", (e as Error).message); }
console.log("resuming from", saved);
const final = await deployLockey(ctx(), saved);
console.log(JSON.stringify(final, null, 2), "\ntotal sends:", sends);
