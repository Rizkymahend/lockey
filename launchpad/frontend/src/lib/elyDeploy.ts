// Step-by-step deployment of the LOCKEY contracts on Elysium, signed by the admin's own wallet (MetaMask).
// Mirrors launchpad/contracts/script/DeployElysium.s.sol. Every step checks the chain first, so a wizard that was
// interrupted (rejected tx, closed tab) resumes where it stopped. No relative-alias imports: also used by a Node test.
import {
  concat, encodeDeployData, encodeFunctionData, getContractAddress, keccak256, pad, toHex,
  type Abi, type Address, type Hex, type PublicClient, type TransactionReceipt,
} from "viem";
import artifacts from "../data/ely-artifacts.json";

export const ELYSIUM_MAINNET = {
  whype: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81" as Address,
  poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1" as Address,
  positionManager: "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518" as Address,
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address,
  create2Deployer: "0x4e59b44847b379578588920cA78FbF26c0B4956C" as Address,
};

export const CURVE = {
  initialMc: 50n * 10n ** 18n, // 50 HYPE
  gradMc: 650n * 10n ** 18n, // 650 HYPE (G/I ≈ 13: pool price = last curve price)
  virtualTokenPerBillion: 10n ** 27n,
  maxCreatorBps: 200n, // creators pick their royalty at launch: 0–2%
  protocolBps: 30n,
};

type Name = keyof typeof artifacts;
const A = (n: Name) => artifacts[n] as { abi: Abi; bytecode: Hex };

export type DeployState = {
  chainId: number;
  owner: Address;
  gate?: Address;
  adapter?: Address;
  feeManager?: Address;
  migrationManager?: Address;
  factory?: Address;
  router?: Address;
  deployBlock?: string;
};

export type DeployCtx = {
  account: Address;
  client: PublicClient;
  /** send a transaction (no `to` = contract creation) and wait for its receipt */
  send: (tx: { to?: Address; data: Hex; label: string }) => Promise<TransactionReceipt>;
  save: (s: DeployState) => void;
  log: (msg: string) => void;
};

const HOOK_MASK = (1n << 14n) - 1n;
const BEFORE_INITIALIZE = 1n << 13n;

export function mineGateSalt(owner: Address) {
  const initCode = encodeDeployData({ abi: A("LockeyPoolGate").abi, bytecode: A("LockeyPoolGate").bytecode, args: [owner] });
  const hash = keccak256(initCode);
  for (let i = 0n; i < 2_000_000n; i++) {
    const salt = pad(toHex(i), { size: 32 });
    const addr = getContractAddress({ from: ELYSIUM_MAINNET.create2Deployer, salt, bytecodeHash: hash, opcode: "CREATE2" });
    if ((BigInt(addr) & HOOK_MASK) === BEFORE_INITIALIZE) return { salt, address: addr, initCode };
  }
  throw new Error("No hook salt found");
}

const hasCode = async (c: PublicClient, a?: Address) => {
  if (!a) return false;
  const code = await c.getCode({ address: a });
  return Boolean(code && code !== "0x");
};
const read = <T>(c: PublicClient, address: Address, name: Name, functionName: string, args: unknown[] = []) =>
  c.readContract({ address, abi: A(name).abi, functionName, args } as never) as Promise<T>;
const call = (name: Name, functionName: string, args: unknown[]) => encodeFunctionData({ abi: A(name).abi, functionName, args } as never);
const same = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export const TOTAL_STEPS = 11;

/** Runs every step that is not done yet. Returns the final state (all addresses filled). */
export async function deployLockey(ctx: DeployCtx, prev: DeployState | null): Promise<DeployState> {
  const { client, account, send, log } = ctx;
  const chainId = await client.getChainId();
  for (const [k, a] of Object.entries(ELYSIUM_MAINNET)) {
    if (!(await hasCode(client, a))) throw new Error(`${k} missing on chain ${chainId}: this is not Elysium mainnet`);
  }
  // a saved state from another chain or another owner is useless
  let s: DeployState = prev && prev.chainId === chainId && same(prev.owner, account) ? { ...prev } : { chainId, owner: account };
  const deploy = async (name: Name, args: unknown[], label: string) => {
    const r = await send({ data: encodeDeployData({ abi: A(name).abi, bytecode: A(name).bytecode, args } as never), label });
    if (!r.contractAddress) throw new Error(`${label}: no contract address in receipt`);
    return r.contractAddress;
  };
  const step = (n: number, msg: string) => log(`[${n}/${TOTAL_STEPS}] ${msg}`);

  // 1. pool gate hook (CREATE2, address carries the BEFORE_INITIALIZE flag)
  const gate = mineGateSalt(account);
  if (!(await hasCode(client, gate.address))) {
    step(1, "Deploy pool gate hook");
    await send({ to: ELYSIUM_MAINNET.create2Deployer, data: concat([gate.salt, gate.initCode]), label: "Pool gate hook" });
    if (!(await hasCode(client, gate.address))) throw new Error("Pool gate was not deployed");
  }
  s = { ...s, gate: gate.address, deployBlock: s.deployBlock || String(await client.getBlockNumber()) };
  ctx.save(s);

  // 2. adapter
  if (!(await hasCode(client, s.adapter))) {
    step(2, "Deploy Uniswap v4 adapter");
    s = { ...s, adapter: await deploy("UniswapV4Adapter", [ELYSIUM_MAINNET.poolManager, ELYSIUM_MAINNET.positionManager, ELYSIUM_MAINNET.permit2, s.gate], "Uniswap v4 adapter") };
    ctx.save(s);
  }
  // 3. gate → adapter
  const gateAdapter = await read<Address>(client, s.gate!, "LockeyPoolGate", "adapter");
  if (/^0x0+$/.test(gateAdapter)) {
    step(3, "Connect gate to adapter");
    await send({ to: s.gate!, data: call("LockeyPoolGate", "setAdapter", [s.adapter]), label: "Connect gate" });
  } else if (!same(gateAdapter, s.adapter)) throw new Error(`Pool gate is already wired to ${gateAdapter}`);

  // 4. fee manager
  if (!(await hasCode(client, s.feeManager))) {
    step(4, "Deploy fee manager");
    s = { ...s, feeManager: await deploy("FeeManager", [account], "Fee manager") };
    ctx.save(s);
  }
  // 5. migration manager
  if (!(await hasCode(client, s.migrationManager))) {
    step(5, "Deploy migration manager");
    s = { ...s, migrationManager: await deploy("MigrationManager", [account, s.adapter], "Migration manager") };
    ctx.save(s);
  }
  // 6. adapter → migration manager
  const adapterMm = await read<Address>(client, s.adapter!, "UniswapV4Adapter", "migrationManager");
  if (/^0x0+$/.test(adapterMm)) {
    step(6, "Connect adapter to migration manager");
    await send({ to: s.adapter!, data: call("UniswapV4Adapter", "setMigrationManager", [s.migrationManager]), label: "Connect adapter" });
  } else if (!same(adapterMm, s.migrationManager)) throw new Error(`Adapter is already wired to ${adapterMm}`);

  // 7. factory
  if (!(await hasCode(client, s.factory))) {
    step(7, "Deploy launchpad factory");
    s = {
      ...s,
      factory: await deploy("LaunchpadFactory", [
        account, s.feeManager, s.migrationManager, ELYSIUM_MAINNET.whype, account,
        CURVE.maxCreatorBps, CURVE.protocolBps, CURVE.initialMc, CURVE.virtualTokenPerBillion, CURVE.initialMc, CURVE.gradMc,
      ], "Launchpad factory"),
    };
    ctx.save(s);
  }
  // 8. native HYPE dev buys
  if (!same(await read<Address>(client, s.factory!, "LaunchpadFactory", "wrappedNative"), ELYSIUM_MAINNET.whype)) {
    step(8, "Enable HYPE dev buys");
    await send({ to: s.factory!, data: call("LaunchpadFactory", "setWrappedNative", [ELYSIUM_MAINNET.whype]), label: "Enable HYPE" });
  }
  // 9 + 10. managers are owned by the factory
  if (!same(await read<Address>(client, s.feeManager!, "FeeManager", "owner"), s.factory)) {
    step(9, "Hand fee manager to factory");
    await send({ to: s.feeManager!, data: call("FeeManager", "transferOwnership", [s.factory]), label: "Fee manager owner" });
  }
  if (!same(await read<Address>(client, s.migrationManager!, "MigrationManager", "owner"), s.factory)) {
    step(10, "Hand migration manager to factory");
    await send({ to: s.migrationManager!, data: call("MigrationManager", "transferOwnership", [s.factory]), label: "Migration manager owner" });
  }
  // 11. router
  if (!(await hasCode(client, s.router))) {
    step(11, "Deploy HYPE router");
    s = { ...s, router: await deploy("NativeRouter", [ELYSIUM_MAINNET.whype, s.factory, s.migrationManager, s.adapter], "HYPE router") };
    ctx.save(s);
  }
  log("All contracts deployed and wired.");
  return s;
}

export const factoryAbi = A("LaunchpadFactory").abi;
