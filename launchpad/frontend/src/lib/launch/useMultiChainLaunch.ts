"use client";

// Launch logic for the chains that are not Pons v2: Elysium (LOCKEY's own contracts) and Solana (Meteora DBC).
import { useState } from "react";
import { useAccount, useConfig, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { estimateGas, readContract, waitForTransactionReceipt } from "wagmi/actions";
import { parseEventLogs, parseUnits, toHex, zeroAddress, zeroHash, type Abi, type Address, type Hex } from "viem";
import { elysiumChain, ELYSIUM_ADDRESSES, elysiumLive } from "@/config/chain";
import { ELY_FACTORY_ABI } from "@/config/abis";
import montraFactoryAbi from "@/config/montra-factory-abi.json";
import { HOOKIT_FACTORY, HOOKIT_FACTORY_ABI, inkChain, type DevFee, type HookitPreset } from "@/config/ink";
import { checkHookitTx, type HookitTx } from "@/lib/launch/hookitTx";
import { withDevBuy } from "@/lib/launch/hookitDevBuy";
import { useSolWallet } from "@/lib/solWallet";

export type LaunchChain = "robinhood" | "elysium" | "solana" | "montra" | "ink";

export type LaunchInput = {
  name: string;
  symbol: string;
  description: string;
  image: string;
  website: string;
  twitter: string;
  telegram: string;
  discord: string;
  devBuy: string; // in the chain's native coin (HYPE / SOL / ETH)
  solFeeBps?: number;
  elyRoyaltyBps?: number; // 0–200 (0–2%)
  hookitPreset?: HookitPreset;
  devFee?: DevFee;
  montraConfigId?: number; // row of Montra's launch menu (fee tier × anti-snipe window)
};

const ELY_SUPPLY = parseUnits("1000000000", 18);
const ELY_POOL_FEE = 10000; // 1% Uniswap v4 pool after graduation

// "@handle", "x.com/handle" or a full link → https link (metadata only keeps https links)
export function socialUrl(v: string, base: string) {
  const s = v.trim();
  if (!s) return "";
  if (/^https:\/\//i.test(s)) return s;
  if (/^[\w.-]+\.[a-z]{2,}\//i.test(s)) return `https://${s}`;
  return `${base}${s.replace(/^@/, "")}`;
}

// Montra builder attribution (ERC-8021 suffix): the code's ASCII, its length, schema 00, then the marker.
// Only launches by other people earn the builder share; ours carry it harmlessly.
function builderSuffix(): Hex | undefined {
  const code = (process.env.NEXT_PUBLIC_MONTRA_BUILDER_CODE || "").trim();
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(code)) return undefined;
  const ascii = Array.from(new TextEncoder().encode(code), (b) => b.toString(16).padStart(2, "0")).join("");
  return `0x${ascii}${code.length.toString(16).padStart(2, "0")}00${"8021".repeat(8)}` as Hex;
}

async function readError(r: Response) {
  const j = await r.json().catch(() => ({}));
  return j.error || `Request failed (${r.status})`;
}

export function useMultiChainLaunch() {
  const config = useConfig();
  const { chain, address } = useAccount();
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const sol = useSolWallet();
  const [step, setStep] = useState<string | null>(null);

  async function launchElysium(input: LaunchInput) {
    if (!elysiumLive) throw new Error("LOCKEY on Elysium is not deployed yet.");
    if (chain?.id !== elysiumChain.id) {
      setStep("Switch your wallet to Elysium…");
      await switchChainAsync({ chainId: elysiumChain.id });
    }

    const { uri } = await pinMetadata(input);

    const devBuy = input.devBuy && Number(input.devBuy) > 0 ? parseUnits(input.devBuy, 18) : 0n;
    setStep("Confirm the launch in your wallet…");
    const hash = await writeContractAsync({
      chainId: elysiumChain.id,
      address: ELYSIUM_ADDRESSES.factory,
      abi: ELY_FACTORY_ABI,
      functionName: "createTokenAndBuy",
      args: [
        {
          name: input.name, symbol: input.symbol, totalSupply: ELY_SUPPLY, metadataURI: uri, quoteToken: ELYSIUM_ADDRESSES.whype,
          poolFeeTier: ELY_POOL_FEE, creatorFeeBps: Math.min(200, Math.max(0, Math.round(input.elyRoyaltyBps ?? 200))),
        },
        devBuy,
        0n,
      ],
      value: devBuy,
    });

    setStep("Deploying on Elysium…");
    const receipt = await waitForTransactionReceipt(config, { hash, chainId: elysiumChain.id });
    if (receipt.status !== "success") throw new Error("The launch transaction failed on-chain.");
    const [ev] = parseEventLogs({ abi: ELY_FACTORY_ABI, eventName: "TokenCreated", logs: receipt.logs });
    if (!ev) throw new Error("Launched, but the token address was not found in the receipt.");
    return { address: ev.args.token as string, tx: hash as string };
  }

  async function pinMetadata(input: LaunchInput) {
    setStep("Saving token info to IPFS…");
    const meta = await fetch("/api/metadata", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: input.name, symbol: input.symbol, description: input.description, image: input.image,
        website: socialUrl(input.website, "https://"), twitter: socialUrl(input.twitter, "https://x.com/"),
        telegram: socialUrl(input.telegram, "https://t.me/"), discord: socialUrl(input.discord, "https://discord.gg/"),
      }),
    });
    if (!meta.ok) throw new Error(await readError(meta));
    return (await meta.json()) as { uri: string; metadata: Record<string, string> };
  }

  // Montra: one factory call makes the token, its Uniswap v4 pool (liquidity locked) and the first buy.
  async function launchMontra(input: LaunchInput) {
    if (input.montraConfigId === undefined) throw new Error("Pick a Montra fee tier.");
    const menuRes = await fetch("/api/montra?fresh=1");
    if (!menuRes.ok) throw new Error(await readError(menuRes));
    const menu = (await menuRes.json()) as { factory: Address; launchFee: string; launchEnabled: boolean; rows: { id: number }[] };
    if (!menu.launchEnabled) throw new Error("Montra has paused launches right now.");
    if (!menu.rows.some((r) => r.id === input.montraConfigId)) throw new Error("That Montra tier is not open any more. Pick another.");
    if (chain?.id !== elysiumChain.id) {
      setStep("Switch your wallet to Elysium…");
      await switchChainAsync({ chainId: elysiumChain.id });
    }
    const { uri, metadata } = await pinMetadata(input);
    const devBuy = input.devBuy && Number(input.devBuy) > 0 ? parseUnits(input.devBuy, 18) : 0n;
    const params = {
      name: input.name,
      symbol: input.symbol,
      metadataURI: uri,
      profile: {
        logo: input.image,
        description: metadata.description || "",
        socials: {
          telegram: metadata.telegram || "", twitter: metadata.twitter || "", discord: metadata.discord || "",
          website: metadata.website || "", extra: "",
        },
      },
      configId: BigInt(input.montraConfigId),
      supply: 0n, // the row's own supply
      salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
      feeRecipients: [] as Address[], // empty = the creator's own wallet
      feeShares: [] as number[],
      firstBuyAmount: devBuy,
      firstBuyMinOut: 0n, // lands inside the launch tx, nothing can trade ahead of it
      permit: { deadline: 0n, v: 0, r: zeroHash, s: zeroHash },
    };
    setStep("Confirm the launch in your wallet…");
    const hash = await writeContractAsync({
      chainId: elysiumChain.id,
      address: menu.factory,
      abi: montraFactoryAbi as Abi,
      functionName: "launch",
      args: [params],
      value: BigInt(menu.launchFee) + devBuy,
      dataSuffix: builderSuffix(),
    } as never);
    setStep("Launching on Montra…");
    const receipt = await waitForTransactionReceipt(config, { hash, chainId: elysiumChain.id });
    if (receipt.status !== "success") throw new Error("The launch transaction failed on-chain.");
    const [ev] = parseEventLogs({ abi: montraFactoryAbi as Abi, eventName: "TokenLaunched", logs: receipt.logs }) as unknown as { args: { token: string } }[];
    if (!ev) throw new Error("Launched, but the token address was not found in the receipt.");
    return { address: ev.args.token, tx: hash as string };
  }

  // Hookit on Ink: their API builds the launch, we check every field, simulate it from this wallet, then the wallet signs.
  // The dev buy is added after the check, with the exact ETH amount shown in the form. Hookit's snipe tax does not apply to it.
  async function launchInk(input: LaunchInput) {
    if (!address) throw new Error("Connect your wallet first.");
    if (!input.hookitPreset) throw new Error("Pick a Hookit preset.");
    const devFee = input.hookitPreset === "dev" ? input.devFee : undefined;
    if (input.hookitPreset === "dev" && !devFee) throw new Error("Pick a dev fee.");
    setStep("Preparing the launch with Hookit…");
    const r = await fetch("/api/ink/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: input.name, symbol: input.symbol, description: input.description, image: input.image, preset: input.hookitPreset, devFee,
        website: socialUrl(input.website, "https://"), twitter: socialUrl(input.twitter, "https://x.com/"),
        telegram: socialUrl(input.telegram, "https://t.me/"), discord: socialUrl(input.discord, "https://discord.gg/"),
      }),
    });
    if (!r.ok) throw new Error(await readError(r));
    const prepared = (await r.json()) as { tx: HookitTx };
    const launchFee = await readContract(config, { chainId: inkChain.id, address: HOOKIT_FACTORY, abi: HOOKIT_FACTORY_ABI, functionName: "launchFee" });
    const checked = checkHookitTx(prepared.tx, { name: input.name, symbol: input.symbol, launchFee, devFee });
    const devBuy = input.devBuy ? parseUnits(input.devBuy, 18) : 0n;
    const openingMcap = devBuy > 0n
      ? await readContract(config, { chainId: inkChain.id, address: HOOKIT_FACTORY, abi: HOOKIT_FACTORY_ABI, functionName: "mcapQuoteFor", args: [zeroAddress] })
      : 0n;
    const tx = withDevBuy(checked, devBuy, openingMcap, input.hookitPreset);

    setStep("Testing the launch on Ink…");
    let gas: bigint;
    try {
      gas = await estimateGas(config, { chainId: inkChain.id, account: address, ...tx });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "";
      console.error("Ink launch simulation failed:", err);
      throw new Error(/insufficient funds|exceeds the balance/i.test(msg) ? "Not enough ETH on Ink for the launch fee, dev buy and gas. Nothing was sent." : "The launch failed its test run on Ink. Nothing was sent.");
    }

    setStep("Switch your wallet to Ink…");
    const switched = await switchChainAsync({ chainId: inkChain.id });
    if (switched.id !== inkChain.id) throw new Error("Your wallet is not on Ink. Nothing was sent.");
    setStep("Confirm the launch in your wallet…");
    const hash = await sendTransactionAsync({ chainId: inkChain.id, ...tx, gas: (gas * 12n) / 10n });
    setStep("Launching on Ink…");
    const receipt = await waitForTransactionReceipt(config, { hash, chainId: inkChain.id });
    if (receipt.status !== "success") throw new Error("The launch transaction failed on-chain.");
    const ev = parseEventLogs({ abi: HOOKIT_FACTORY_ABI, eventName: "TokenLaunched", logs: receipt.logs })
      .find((l) => l.address.toLowerCase() === HOOKIT_FACTORY.toLowerCase());
    if (!ev) throw new Error("Launched, but the token address was not found in the receipt.");
    return { address: ev.args.token as string, tx: hash as string };
  }

  async function launchSolana(input: LaunchInput) {
    if (!sol.address) throw new Error("Connect a Solana wallet (Phantom, Solflare, Backpack) first.");
    setStep("Preparing the Solana transaction…");
    const r = await fetch("/api/sol/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: input.name, symbol: input.symbol, description: input.description, image: input.image,
        twitter: socialUrl(input.twitter, "https://x.com/"), telegram: socialUrl(input.telegram, "https://t.me/"),
        website: socialUrl(input.website, "https://"), devBuySol: Number(input.devBuy || 0),
        feeBps: input.solFeeBps || 100, creator: sol.address,
      }),
    });
    if (!r.ok) throw new Error(await readError(r));
    const prepared = await r.json();
    setStep("Confirm the launch in your wallet…");
    const sig = await sol.send(prepared.tx);
    setStep("Waiting for Solana confirmation…");
    await sol.wait(sig);
    return { address: prepared.mint as string, tx: sig };
  }

  async function launch(target: Exclude<LaunchChain, "robinhood">, input: LaunchInput) {
    try {
      if (target === "ink") return await launchInk(input);
      if (target === "montra") return await launchMontra(input);
      return target === "elysium" ? await launchElysium(input) : await launchSolana(input);
    } finally {
      setStep(null);
    }
  }

  return { launch, step };
}
