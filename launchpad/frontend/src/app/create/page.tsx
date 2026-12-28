"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAccount, useWriteContract, useWaitForTransactionReceipt, useReadContract, useBalance, useSwitchChain } from "wagmi";
import { formatUnits, parseUnits, parseEventLogs, toHex, isAddress, getAddress, zeroAddress } from "viem";
import { Rocket, Info, AlertCircle, CheckCircle2, Sparkles, UploadCloud, X, Loader2, Coins, Globe, MessageSquare, Send } from "lucide-react";
import { CONTRACT_ADDRESSES, robinhoodChain } from "@/config/chain";
import { ensureRobinhood } from "@/lib/launch/ensureRobinhood";
import { PONS_FACTORY_ABI, PONS_ROUTER_ABI } from "@/config/abis";
import { PONS_V3, PONS_V3_FACTORY_ABI } from "@/config/ponsV3";
import { useToast } from "@/components/Toast";
import { checkLogoBeforeLaunch, logoDisplayUrl, logoProblem } from "@/lib/logo";
import { useMultiChainLaunch, type LaunchChain } from "@/lib/launch/useMultiChainLaunch";
import { useSolWallet } from "@/lib/solWallet";
import { elysiumChain, elysiumLive } from "@/config/chain";
import { MONTRA_FALLBACK_ROWS } from "@/config/montra-menu";
import { HOOKIT_FACTORY, HOOKIT_FACTORY_ABI, HOOKIT_PRESETS, HOOKIT_BASE_CREATOR_SHARE, HOOKIT_BASE_FEE, DEV_FEES, inkChain, isDevFee, isHookitPreset, type DevFee, type HookitPreset } from "@/config/ink";
import { devBuyCap, devBuyWei, type BuyUnit } from "@/lib/launch/hookitDevBuy";
import { InkDevBuy } from "@/components/InkDevBuy";

const CHAINS: { key: LaunchChain; label: string; unit: string; note: string; hidden?: boolean }[] = [
  { key: "robinhood", label: "Robinhood Chain", unit: "ETH", note: "Pons v2 / v3" },
  { key: "ink", label: "Ink", unit: "ETH", note: "Hookit" },
  // LOCKEY's own Elysium curve is hidden for now (Montra is where Elysium buyers are); its code stays in place
  { key: "elysium", label: "Elysium", unit: "HYPE", note: "LOCKEY curve", hidden: true },
  { key: "montra", label: "Elysium · Montra", unit: "HYPE", note: "Montra launchpad" },
  { key: "solana", label: "Solana", unit: "SOL", note: "Meteora DBC" },
];
const snipeLabel = (s: number) => (s === 0 ? "Off" : s < 60 ? `${s}s` : `${s / 60}m`);
type SolTier = { feeBps: number; total: number; creator: number; platform: number; live: boolean };

const DRAFT_KEY = "lockey_create_draft";

export default function CreateTokenPage() {
  const router = useRouter();
  const toast = useToast();
  const { isConnected, address } = useAccount();
  const sol = useSolWallet();
  const multi = useMultiChainLaunch();
  const [chainKey, setChainKey] = useState<LaunchChain>("robinhood");
  const [hookitPreset, setHookitPreset] = useState<HookitPreset>("clean");
  const [devFee, setDevFee] = useState<DevFee>(3); // Ink, Dev Fee preset: % of every swap paid to the launching wallet
  const [solTiers, setSolTiers] = useState<SolTier[]>([]);
  const [solFeeBps, setSolFeeBps] = useState(100);
  const [elyRoyaltyBps, setElyRoyaltyBps] = useState(200); // Elysium creator royalty, 0–2%
  // the verified menu shows at once; the live one from /api/montra replaces it
  const [montraRows, setMontraRows] = useState(MONTRA_FALLBACK_ROWS);
  const [montraLive, setMontraLive] = useState(false);
  const [montraError, setMontraError] = useState<string | null>(null);
  const [montraFee, setMontraFee] = useState(3); // tier the user chose: 3% → creator 2.6%
  const [montraSnipe, setMontraSnipe] = useState(30); // anti-snipe window in seconds (0 = off)
  const [solCluster, setSolCluster] = useState("");
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [multiBusy, setMultiBusy] = useState(false);
  const isEvm = chainKey !== "solana";
  const unit = CHAINS.find((c) => c.key === chainKey)!.unit;

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [discord, setDiscord] = useState("");
  
  // Custom Creator Royalty Rate Selection (0% to 10%)
  const [creatorFeePercent, setCreatorFeePercent] = useState<number>(2); // Default 2%: best median creator tax in the 30-day Pons data
  // Pons native buyback: part of the swept fees buys the token back on-chain (verifiable by holders)
  const [buyback, setBuyback] = useState(false);
  // Pons v2 (default): bonding curve that graduates to Uniswap v4. v3: token + Uniswap v4 pool in one tx, no curve
  const [ponsVersion, setPonsVersion] = useState<2 | 3>(2);
  // Wallet that receives the royalties (empty = the launching wallet). Written on-chain, can't be changed later.
  const [feeRecipient, setFeeRecipient] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Optional Initial Dev Buy (in ETH)
  const [devBuyAmount, setDevBuyAmount] = useState<string>("");
  const [inkBuy, setInkBuy] = useState(""); // Ink has its own field: it can be typed in $, which must never be read as ETH elsewhere
  const [inkBuyUnit, setInkBuyUnit] = useState<BuyUnit>("ETH");

  // Pinata Image Upload States
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [logoLink, setLogoLink] = useState("");
  const [isCheckingLogo, setIsCheckingLogo] = useState(false);
  const [draftReady, setDraftReady] = useState(false);

  // Pre-fill from URL query parameters (from X Narrative Radar)
  useEffect(() => {
    if (typeof window !== "undefined") {
      const searchParams = new URLSearchParams(window.location.search);
      // No params in the link (reload, wallet connect, menu click): use the saved draft.
      let draft: Record<string, string> = {};
      if (!searchParams.get("name") && !searchParams.get("symbol")) {
        try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}") || {}; } catch {}
      }
      const qName = searchParams.get("name") || draft.name;
      const qSymbol = searchParams.get("symbol") || draft.symbol;
      const qDesc = searchParams.get("desc") || searchParams.get("description") || draft.description;
      const qLogo = searchParams.get("logo") || searchParams.get("imageUrl") || draft.imageUrl;
      const qTwitter = searchParams.get("twitter") || draft.twitter;
      const qWebsite = searchParams.get("website") || draft.website;
      if (draft.telegram) setTelegram(draft.telegram);
      if (draft.discord) setDiscord(draft.discord);

      if (qName) setName(qName);
      if (qSymbol) setSymbol(qSymbol);
      if (qDesc) setDescription(qDesc);
      if (qLogo) {
        setImageUrl(qLogo);
        setImagePreview(logoDisplayUrl(qLogo));
        setLogoLink(qLogo);
        setUploadError(logoProblem(qLogo));
      }
      const qChain = searchParams.get("chain");
      // old ?chain=elysium links now open Montra, the visible Elysium option
      if (qChain === "elysium" || qChain === "montra") setChainKey("montra");
      if (qChain === "solana" || qChain === "ink") setChainKey(qChain);
      const qPreset = searchParams.get("preset");
      if (isHookitPreset(qPreset)) setHookitPreset(qPreset);
      const qFee = Number(searchParams.get("fee"));
      if (isDevFee(qFee)) setDevFee(qFee);
      const qTier = Number(searchParams.get("tier"));
      if (qTier > 0) setMontraFee(qTier);
      const qSnipe = searchParams.get("snipe");
      if (qSnipe !== null && Number(qSnipe) >= 0) setMontraSnipe(Number(qSnipe));
      const qRecipient = searchParams.get("recipient");
      if (qRecipient) setFeeRecipient(qRecipient);
      if (searchParams.get("buyback") === "1") setBuyback(true);
      if (searchParams.get("pons") === "v3") setPonsVersion(3);
      if (qTwitter) setTwitter(qTwitter);
      if (qWebsite) {
        setWebsite(qWebsite);
      } else if (qTwitter) {
        setWebsite(qTwitter);
      }
    }
    setDraftReady(true);
  }, []);

  // Keep the form in a draft so a reload never empties it.
  useEffect(() => {
    if (!draftReady) return;
    try {
      const d = { name, symbol, description, imageUrl, website, twitter, telegram, discord };
      if (Object.values(d).some(Boolean)) localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
      else localStorage.removeItem(DRAFT_KEY);
    } catch {}
  }, [draftReady, name, symbol, description, imageUrl, website, twitter, telegram, discord]);

  useEffect(() => {
    if (chainKey !== "solana") return;
    fetch("/api/sol/config").then((r) => r.json()).then((c) => {
      setSolCluster(c.cluster || "");
      const tiers: SolTier[] = c.tiers || [];
      setSolTiers(tiers);
      const firstLive = tiers.find((t) => t.live);
      if (firstLive) setSolFeeBps((cur) => (tiers.some((t) => t.live && t.feeBps === cur) ? cur : firstLive.feeBps));
    }).catch(() => setSolTiers([]));
  }, [chainKey]);

  useEffect(() => {
    if (chainKey !== "montra" || montraLive) return;
    setMontraError(null);
    fetch("/api/montra").then((r) => r.json()).then((j) => {
      if (j.error) throw new Error(j.error);
      if (j.rows?.length) setMontraRows(j.rows);
      setMontraLive(true);
    }).catch(() => setMontraError("Could not refresh Montra's menu just now; the launch checks it again before you sign."));
  }, [chainKey, montraLive]);

  const montraRow = montraRows.find((r) => r.feePct === montraFee && r.antiSnipeSec === montraSnipe);
  const montraFees = Array.from(new Set(montraRows.map((r) => r.feePct))).sort((a, b) => a - b);
  const montraSnipes = Array.from(new Set(montraRows.filter((r) => r.feePct === montraFee).map((r) => r.antiSnipeSec))).sort((a, b) => a - b);

  useEffect(() => {
    if (chainKey !== "solana" || !sol.address) { setSolBalance(null); return; }
    fetch(`/api/sol/balance/${sol.address}`).then((r) => r.json()).then((j) => setSolBalance(typeof j.sol === "number" ? j.sol : null)).catch(() => {});
  }, [chainKey, sol.address]);

  const uploadToPinata = async (file: File) => {
    setIsUploadingImage(true);
    setUploadError(null);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("/api/upload", {
        method: "POST",
        body: formData,
      });

      let data: any;
      try {
        data = await res.json();
      } catch {
        if (res.status === 413) {
          throw new Error("Image exceeds web server size limit (HTTP 413). Please upload an image under 1MB or update Nginx client_max_body_size.");
        }
        throw new Error(`Upload failed with server status ${res.status}`);
      }

      if (!res.ok) {
        throw new Error(data.error || "Failed to upload image");
      }

      const resolvedUrl = data.ipfsUri?.startsWith("ipfs://")
        ? data.ipfsUri
        : (typeof window !== "undefined" && (data.url?.startsWith("/") || data.gatewayUrl?.startsWith("/"))
          ? `${window.location.origin}${data.url || data.gatewayUrl}`
          : (data.url || data.gatewayUrl || data.ipfsUri));

      setImageUrl(resolvedUrl);
      // Not on IPFS and not on a public https site: warn now, the launch button refuses it later.
      const problem = logoProblem(resolvedUrl);
      if (problem) setUploadError(data.local ? `Saved only on this server, not on IPFS. ${problem}` : problem);
    } catch (err: unknown) {
      console.error("Image upload error:", err);
      const msg = err instanceof Error ? err.message : "Failed to upload image";
      setUploadError(msg);
    } finally {
      setIsUploadingImage(false);
    }
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      setUploadError("File size exceeds 5MB limit");
      return;
    }

    setImageFile(file);
    const previewUrl = URL.createObjectURL(file);
    setImagePreview(previewUrl);

    uploadToPinata(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setUploadError("File must be an image format (PNG, JPG, WebP, GIF, SVG)");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setUploadError("File size exceeds 5MB limit");
      return;
    }

    setImageFile(file);
    const previewUrl = URL.createObjectURL(file);
    setImagePreview(previewUrl);

    uploadToPinata(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleRemoveImage = () => {
    setImageFile(null);
    if (imagePreview) {
      URL.revokeObjectURL(imagePreview);
    }
    setImagePreview(null);
    setImageUrl("");
    setLogoLink("");
    setUploadError(null);
  };

  // Read Protocol Settings from the Pons v2 and v3 factories
  const { data: launchFeeV2 } = useReadContract({
    address: CONTRACT_ADDRESSES.factory,
    abi: PONS_FACTORY_ABI,
    functionName: "launchFee",
  });

  const { data: expectedEconomicsV2 } = useReadContract({
    address: CONTRACT_ADDRESSES.factory,
    abi: PONS_FACTORY_ABI,
    functionName: "previewLaunchEconomics",
    args: [0n, "0x0000000000000000000000000000000000000000"],
  });

  const { data: launchFeeV3 } = useReadContract({
    address: PONS_V3.factory,
    abi: PONS_V3_FACTORY_ABI,
    functionName: "launchFee",
  });

  const { data: expectedEconomicsV3 } = useReadContract({
    address: PONS_V3.factory,
    abi: PONS_V3_FACTORY_ABI,
    functionName: "previewLaunchEconomics",
    args: [0n, "0x0000000000000000000000000000000000000000"],
  });

  const { data: hookitLaunchFee } = useReadContract({
    chainId: inkChain.id,
    address: HOOKIT_FACTORY,
    abi: HOOKIT_FACTORY_ABI,
    functionName: "launchFee",
    query: { enabled: chainKey === "ink" },
  });
  const inkRead = { chainId: inkChain.id, address: HOOKIT_FACTORY, abi: HOOKIT_FACTORY_ABI, args: [zeroAddress], query: { enabled: chainKey === "ink", refetchInterval: 30_000 } } as const;
  const { data: inkOpeningMcap } = useReadContract({ ...inkRead, functionName: "mcapQuoteFor" });
  const { data: inkEthUsd } = useReadContract({ ...inkRead, functionName: "quoteUsdX18" });

  const launchFee = ponsVersion === 3 ? launchFeeV3 : launchFeeV2;
  const expectedEconomics = ponsVersion === 3 ? expectedEconomicsV3 : expectedEconomicsV2;

  const { data: userEthBalance } = useBalance({
    address: address,
    chainId: chainKey === "ink" ? inkChain.id : chainKey === "elysium" || chainKey === "montra" ? elysiumChain.id : robinhoodChain.id,
  });

  const { writeContract, data: txHash, isPending: isSubmitting } = useWriteContract({
    mutation: { onError: (err) => setErrorMessage(err.message.split("\n")[0]) },
  });
  const { switchChainAsync } = useSwitchChain();
  const { data: txReceipt, isLoading: isWaitingTx, isSuccess: isCreated } = useWaitForTransactionReceipt({ hash: txHash, chainId: robinhoodChain.id });

  const redirectedRef = useRef(false);

  useEffect(() => {
    if (isCreated && txReceipt && !redirectedRef.current) {
      let tokenAddr: string | null = null;
      let curveAddr: string | null = null;
      try {
        const parsedLogs = parseEventLogs({
          abi: PONS_FACTORY_ABI,
          eventName: "TokenLaunched",
          logs: txReceipt.logs,
        });
        if (parsedLogs.length > 0 && parsedLogs[0].args?.token) {
          tokenAddr = parsedLogs[0].args.token;
          curveAddr = parsedLogs[0].args.curve || null;
        }
        // v3 launches emit TokenLaunchedInstant from the v3 factory and have no curve
        const instant = parseEventLogs({ abi: PONS_V3_FACTORY_ABI, eventName: "TokenLaunchedInstant", logs: txReceipt.logs })
          .find((l) => l.address.toLowerCase() === PONS_V3.factory.toLowerCase());
        if (!tokenAddr && instant?.args.token) tokenAddr = instant.args.token;
      } catch (err) {
        console.warn("Error parsing TokenLaunched event:", err);
      }

      if (!tokenAddr && ponsVersion === 2) {
        const factoryAddr = CONTRACT_ADDRESSES.factory.toLowerCase();
        for (const log of txReceipt.logs) {
          if (log.address.toLowerCase() === factoryAddr && log.topics[1]) {
            tokenAddr = `0x${log.topics[1].slice(26)}`;
            if (log.topics[2]) {
              curveAddr = `0x${log.topics[2].slice(26)}`;
            }
            break;
          }
        }
      }

      if (tokenAddr) {
        redirectedRef.current = true;

        // Persist token to platform backend & local cache so it appears exclusively in Lockey Explorer
        try {
          fetch("/api/tokens", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              token: tokenAddr,
              curve: curveAddr || "",
              deployer: address,
              name,
              symbol,
              logo: imageUrl || "",
              description,
              txHash,
              blockNumber: txReceipt.blockNumber ? txReceipt.blockNumber.toString() : "",
            }),
          }).catch((e) => console.warn("Could not register token to platform API:", e));

          const existingLocal = JSON.parse(localStorage.getItem("lockey_platform_tokens") || "[]");
          if (!existingLocal.some((t: { token?: string }) => t.token?.toLowerCase() === tokenAddr?.toLowerCase())) {
            existingLocal.unshift({
              token: tokenAddr,
              curve: curveAddr || "",
              deployer: address,
              name,
              symbol,
              logo: imageUrl || "",
              description,
              txHash,
              createdAt: new Date().toISOString(),
            });
            localStorage.setItem("lockey_platform_tokens", JSON.stringify(existingLocal));
          }
        } catch (err) {
          console.warn("Failed to cache platform token:", err);
        }

        toast.success(
          "Token Launched Successfully via Lockey!",
          curveAddr ? "Entering live token curve trading page..." : "Entering the token's live pool page...",
          txHash
        );

        try { localStorage.removeItem(DRAFT_KEY); } catch {}

        // Automatically navigate into the token page
        const timer = setTimeout(() => {
          router.push(`/token/${tokenAddr}`);
        }, 1200);

        return () => clearTimeout(timer);
      }
    }
  }, [isCreated, txReceipt, txHash, router, toast, address, name, symbol, imageUrl, description, ponsVersion]);

  // Dev Buy Calculations
  const inkBuyWei = devBuyWei(inkBuy, inkBuyUnit, inkEthUsd);
  const inkBuyCap = inkOpeningMcap ? devBuyCap(inkOpeningMcap, hookitPreset) : 0n;
  const inkUsd = (wei: bigint) => (inkEthUsd ? `$${(Number(formatUnits(wei, 18)) * Number(formatUnits(inkEthUsd, 18))).toFixed(2)}` : "");
  const inkBuyError = chainKey !== "ink" || inkBuy.trim() === "" ? null
    : inkBuyWei === null ? (inkBuyUnit === "USD" && !inkEthUsd ? "Waiting for the ETH price…" : "Type a plain number, for example 25 or 0.01.")
    : inkBuyWei > 0n && !inkOpeningMcap ? "Waiting for Hookit's limit…"
    : inkBuyWei > inkBuyCap ? `Hookit allows at most ${Number(formatUnits(inkBuyCap, 18)).toFixed(5)} ETH (${inkUsd(inkBuyCap)}) with this preset.`
    : null;
  const parsedDevBuy = chainKey === "ink" ? (inkBuyWei ?? 0n)
    : devBuyAmount && Number(devBuyAmount) > 0 ? parseUnits(devBuyAmount, 18) : 0n;

  // Pons charges a launch fee; LOCKEY on Elysium and Solana only cost gas / rent
  const currentLaunchFee = chainKey === "robinhood" ? (launchFee ?? parseUnits("0.0005", 18)) : chainKey === "ink" ? (hookitLaunchFee ?? 0n) : 0n;
  const totalRequiredEth = currentLaunchFee + parsedDevBuy;

  const isInsufficientEth = isEvm
    ? Boolean(userEthBalance && userEthBalance.value < totalRequiredEth)
    : solBalance !== null && solBalance < Number(devBuyAmount || 0) + 0.03;
  const walletReady = isEvm ? isConnected : Boolean(sol.address);
  const chainOpen = chainKey === "robinhood"
    || (chainKey === "ink" && hookitLaunchFee !== undefined)
    || (chainKey === "elysium" ? elysiumLive : chainKey === "montra" ? Boolean(montraRow) : solTiers.some((t) => t.live));

  const inkCreatorPct = hookitPreset === "dev" ? HOOKIT_BASE_CREATOR_SHARE + devFee : HOOKIT_BASE_CREATOR_SHARE;

  // Elysium + Solana: metadata to IPFS, the wallet signs, then open the token page
  const handleMultiChainDeploy = async () => {
    if (inkBuyError) { setErrorMessage(`Dev buy: ${inkBuyError}`); return; }
    setIsCheckingLogo(true);
    const logoError = await checkLogoBeforeLaunch(imageUrl);
    setIsCheckingLogo(false);
    if (logoError) { setErrorMessage(logoError); return; }
    setMultiBusy(true);
    try {
      const target = chainKey as Exclude<LaunchChain, "robinhood">;
      const res = await multi.launch(target, {
        name: name.trim(), symbol: symbol.trim(), description, image: imageUrl.trim(),
        website, twitter, telegram, discord, devBuy: target === "ink" ? formatUnits(parsedDevBuy, 18) : devBuyAmount, solFeeBps, elyRoyaltyBps, hookitPreset, devFee, montraConfigId: montraRow?.id,
      });
      try { localStorage.removeItem(DRAFT_KEY); } catch {}
      toast.success("Token launched via LOCKEY!", `Live on ${CHAINS.find((c) => c.key === chainKey)!.label}. Opening the token page…`);
      if (target === "ink") {
        // Hookit coins live on Hookit's own token page
        window.location.href = `https://www.hookit.fun/token/${res.address}`;
      } else if (target === "montra") {
        // Montra tokens live on Montra's own token page
        window.location.href = `https://montraxyz.com/token/${res.address.toLowerCase()}`;
      } else {
        router.push(`/${target}/token/${res.address}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message.split("\n")[0] : "Launch failed.";
      setErrorMessage(msg);
      toast.error("Launch failed", msg);
    } finally {
      setMultiBusy(false);
    }
  };

  const handleDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!name || !symbol) return;
    if (chainKey !== "robinhood") return handleMultiChainDeploy();
    if (!address) {
      setErrorMessage("Please connect your Web3 wallet first.");
      return;
    }

    const recipientInput = feeRecipient.trim();
    if (recipientInput && !isAddress(recipientInput)) {
      setErrorMessage("Royalty recipient must be a valid 0x wallet address (or leave it empty to use your wallet).");
      return;
    }
    const royaltyRecipient = recipientInput ? getAddress(recipientInput) : address;

    // The logo is written on-chain and can never be changed, so make sure anyone can load it.
    setIsCheckingLogo(true);
    const logoError = await checkLogoBeforeLaunch(imageUrl);
    setIsCheckingLogo(false);
    if (logoError) {
      setErrorMessage(logoError);
      return;
    }

    try {
      // Without this the wallet sends on whatever network it is on (it once opened on Ink).
      await ensureRobinhood(switchChainAsync);

      const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const fallbackEconomics = expectedEconomics || "0x0000000000000000000000000000000000000000000000000000000000000000";

      const tokenParams = {
        name,
        symbol,
        logo: imageUrl.trim(),
        description,
        socials: {
          twitter: twitter.trim(),
          telegram: telegram.trim(),
          discord: discord.trim(),
          website: website.trim(),
          farcaster: "",
        },
        creatorFeeRecipient: royaltyRecipient,
        creatorTaxBps: Math.min(Math.max(Math.round(creatorFeePercent * 100), 0), 1000),
        buybackEnabled: buyback,
        expectedEconomics: fallbackEconomics,
        salt,
      };

      if (ponsVersion === 3) {
        // One call: token + locked Uniswap v4 pool, and the opening buy (no snipe tax or fees on it). Value must be exact.
        writeContract({
          chainId: robinhoodChain.id,
          address: PONS_V3.factory,
          abi: PONS_V3_FACTORY_ABI,
          functionName: "launchTokenInstant",
          args: [
            tokenParams,
            0n, // launchConfigId 0 (default config)
            "0x0000000000000000000000000000000000000000", // native ETH pairToken
            parsedDevBuy,
            0n, // minDevBuyOut
          ],
          value: totalRequiredEth,
        });
      } else if (parsedDevBuy > 0n) {
        writeContract({
          chainId: robinhoodChain.id,
          address: CONTRACT_ADDRESSES.launchAndBuy,
          abi: PONS_ROUTER_ABI,
          functionName: "launchAndBuy",
          args: [
            tokenParams,
            0n, // launchConfigId 0 (Standard fixed supply)
            "0x0000000000000000000000000000000000000000", // native ETH pairToken
            parsedDevBuy,
            0n, // minTokensOut
            address, // recipient
            [], // extra snipe exemptions
          ],
          value: totalRequiredEth,
        });
      } else {
        writeContract({
          chainId: robinhoodChain.id,
          address: CONTRACT_ADDRESSES.factory,
          abi: PONS_FACTORY_ABI,
          functionName: "launchToken",
          args: [
            tokenParams,
            0n,
            "0x0000000000000000000000000000000000000000",
          ],
          value: currentLaunchFee,
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to initiate token deployment.";
      console.error(err);
      toast.error("Deployment Error", msg.split("\n")[0]);
      setErrorMessage(msg);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-8 pb-20">
      {/* Header Banner */}
      <div className="space-y-2">
        <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-md bg-yellow-400/10 text-yellow-400 text-xs font-mono font-bold tracking-wide border border-yellow-400/30">
          <Sparkles className="w-4 h-4 text-yellow-400" />
          <span>Creator Blueprint • {chainKey === "robinhood" ? `Pons v${ponsVersion} on Robinhood Chain` : chainKey === "ink" ? "Hookit on Ink" : chainKey === "elysium" ? "LOCKEY curve on Elysium" : chainKey === "montra" ? "Montra on Elysium" : "Meteora DBC on Solana"}</span>
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight flex items-center space-x-2">
          <span>Launch Meme Token</span>
          <span className="text-3xl">🚀</span>
        </h1>
        <p className="text-sm text-zinc-400">
          {chainKey === "ink"
            ? "Launch on Hookit: one transaction makes the token and its Uniswap v4 pool on Ink. No bonding curve, it trades from the first block."
            : chainKey === "montra"
            ? "Launch on Montra, the main launchpad on Elysium: one transaction makes the token and its Uniswap v4 pool, with all liquidity locked from the first block."
            : chainKey === "solana"
            ? "Deploy a Solana token on a Meteora bonding curve. At graduation all liquidity moves to a Meteora DAMM v2 pool and is locked forever."
            : chainKey === "robinhood" && ponsVersion === 3
            ? "Launch on Pons v3: one transaction makes the token and its own Uniswap v4 pool with the whole supply locked forever. No bonding curve, it trades on the pool from the first block."
            : `Deploy token with automated bonding curve & liquidity migration to Uniswap v4 on ${chainKey === "elysium" ? "Elysium" : "Robinhood Chain"} (Zero-Rug Guarantee).`}
        </p>

        {/* Chain picker */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-3 max-w-3xl">
          {CHAINS.filter((c) => !c.hidden).map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => { setChainKey(c.key); setErrorMessage(null); }}
              className={`py-2 px-3 rounded-lg border text-left transition ${
                chainKey === c.key ? "border-yellow-400 bg-yellow-400/10 text-yellow-300" : "border-zinc-800 bg-[#121318] text-zinc-300 hover:border-zinc-600"
              }`}
            >
              <span className="block text-sm font-bold">{c.label}</span>
              <span className="block text-[11px] font-mono opacity-70">{c.note} · {c.unit}</span>
            </button>
          ))}
        </div>

        {chainKey === "robinhood" && (
          <div className="grid grid-cols-2 gap-2 pt-2 max-w-md">
            {([
              { v: 2 as const, label: "Pons v2", note: "Bonding curve, graduates" },
              { v: 3 as const, label: "Pons v3", note: "Instant Uniswap v4 pool" },
            ]).map((o) => (
              <button
                key={o.v}
                type="button"
                onClick={() => { setPonsVersion(o.v); setErrorMessage(null); }}
                className={`py-2 px-3 rounded-lg border text-left transition ${
                  ponsVersion === o.v ? "border-yellow-400 bg-yellow-400/10 text-yellow-300" : "border-zinc-800 bg-[#121318] text-zinc-300 hover:border-zinc-600"
                }`}
              >
                <span className="block text-sm font-bold">{o.label}</span>
                <span className="block text-[11px] font-mono opacity-70">{o.note}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Form: Blueprint Sketchpad */}
        <form onSubmit={handleDeploy} className="lg:col-span-7 space-y-6 bg-[#121318] border border-zinc-800 rounded-2xl p-6 sm:p-8 shadow-sm relative">

          <div className="space-y-5">
            <div>
              <label className="block text-base font-hand font-bold text-slate-200 mb-1">
                Token Name *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Robinhood Doge"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-4 py-2.5 sketch-inset text-sm font-hand text-white placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-base font-hand font-bold text-slate-200 mb-1">
                Ticker Symbol *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. RDOGE"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                className="w-full px-4 py-2.5 sketch-inset text-sm text-white uppercase font-mono placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            {chainKey === "robinhood" ? (
              <>
            {/* Creator Fee Royalty Stamps */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-base font-hand font-bold text-slate-200">
                  Creator Trading Royalty *
                </label>
                <span className="text-sm font-mono text-yellow-300 font-bold">
                  {creatorFeePercent}% ({creatorFeePercent * 100} bps)
                </span>
              </div>
              
              <p className="text-xs font-hand text-slate-400">
                Royalties collect on every buy & sell {ponsVersion === 3 ? "in the token's pool" : "on the bonding curve"} (max 10%). They are swept to the Pons fee escrow and you claim them from there:
              </p>

              <div className="grid grid-cols-5 gap-2.5 pt-1">
                {[0, 1, 2, 3, 5].map((fee) => {
                  const isSelected = creatorFeePercent === fee;
                  return (
                    <button
                      key={fee}
                      type="button"
                      onClick={() => setCreatorFeePercent(fee)}
                      className={`py-2 rounded-sketch font-bold font-hand transition flex flex-col items-center justify-center ${
                        isSelected
                          ? "sketch-btn-primary text-slate-950 font-bold"
                          : "sketch-btn-secondary text-slate-300"
                      }`}
                    >
                      <span className="text-base">{fee}%</span>
                      <span className="text-[10px] opacity-80">Royalty</span>
                    </button>
                  );
                })}
              </div>

              <label className="flex items-center gap-2 pt-2 text-sm font-hand text-slate-300">
                <input type="checkbox" checked={buyback} onChange={(e) => setBuyback(e.target.checked)} />
                {ponsVersion === 3
                  ? "Buyback & burn (part of your creator fees buys the token back on every sweep; you can burn what it buys, or turn it on later in Creator Dashboard)"
                  : "On-chain buyback (part of the fees buys the token back when fees are swept)"}
              </label>

              <label className="block text-sm font-hand font-bold text-slate-300 pt-2">
                Royalty Recipient (Optional)
              </label>
              <input
                type="text"
                placeholder={address ? `${address} (your wallet)` : "0x… (empty = your wallet)"}
                value={feeRecipient}
                onChange={(e) => setFeeRecipient(e.target.value)}
                spellCheck={false}
                className="w-full px-4 py-2.5 sketch-inset text-xs text-white font-mono placeholder:text-slate-500 focus:outline-none"
              />
              <p className="text-xs font-hand text-slate-400">
                Royalties go to this wallet and it claims them in the Creator Dashboard. Written on-chain — cannot be changed after launch.
              </p>
            </div>



              </>
            ) : chainKey === "ink" ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-base font-hand font-bold text-slate-200">Hookit Preset *</label>
                  <span className="text-sm font-mono text-yellow-300 font-bold">you get {inkCreatorPct}% of every swap</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {HOOKIT_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={hookitPreset === p.id}
                      onClick={() => setHookitPreset(p.id)}
                      className={`py-2 rounded-sketch font-bold font-hand transition flex flex-col items-center ${hookitPreset === p.id ? "sketch-btn-primary text-slate-950" : "sketch-btn-secondary text-slate-300"}`}
                    >
                      <span className="text-base">{p.label}</span>
                      <span className="text-[10px] opacity-80">{p.id === "dev" && hookitPreset === "dev" ? `${HOOKIT_BASE_FEE + devFee}%` : p.fee} swap fee</span>
                    </button>
                  ))}
                </div>
                {hookitPreset === "dev" && (
                  <div className="space-y-2">
                    <label className="block text-sm font-hand font-bold text-slate-300">Dev fee, all to your wallet</label>
                    <div className="grid grid-cols-3 gap-2.5">
                      {DEV_FEES.map((fee) => (
                        <button
                          key={fee}
                          type="button"
                          aria-pressed={devFee === fee}
                          onClick={() => setDevFee(fee)}
                          className={`py-2 rounded-sketch font-bold font-hand transition flex flex-col items-center ${devFee === fee ? "sketch-btn-primary text-slate-950" : "sketch-btn-secondary text-slate-300"}`}
                        >
                          <span className="text-base">{fee}%</span>
                          <span className="text-[10px] opacity-80">traders pay {HOOKIT_BASE_FEE + fee}%</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <p className="text-xs font-hand text-slate-300">{HOOKIT_PRESETS.find((p) => p.id === hookitPreset)!.what}</p>
                <p className="text-xs font-hand text-slate-400">Every preset opens with a 90% tax on buys that fades over 30 seconds, and blocks sandwich bots. Fixed at launch.</p>
              </div>
            ) : chainKey === "montra" ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-base font-hand font-bold text-slate-200">Trading Fee Tier *</label>
                  {montraRow && <span className="text-sm font-mono text-yellow-300 font-bold">you get {montraRow.creatorPct}% → {montraRow.creatorPctLater}%</span>}
                </div>
                <p className="text-xs font-hand text-slate-400">Every buy &amp; sell pays this fee in HYPE. Montra keeps 0.4%, the rest is yours (a little less once the pool&apos;s LP fee turns on). Fixed at launch.</p>
                <div className="grid grid-cols-5 gap-2.5">
                  {montraFees.map((fee) => (
                    <button
                      key={fee}
                      type="button"
                      onClick={() => {
                        setMontraFee(fee);
                        // keep the chosen anti-snipe window when the new tier offers it, else switch it off
                        if (!montraRows.some((r) => r.feePct === fee && r.antiSnipeSec === montraSnipe)) setMontraSnipe(0);
                      }}
                      className={`py-2 rounded-sketch font-bold font-hand transition flex flex-col items-center ${montraFee === fee ? "sketch-btn-primary text-slate-950" : "sketch-btn-secondary text-slate-300"}`}
                    >
                      <span className="text-base">{fee}%</span>
                      <span className="text-[10px] opacity-80">you {montraRows.find((r) => r.feePct === fee)?.creatorPct ?? "…"}%</span>
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-3">
                  <label className="text-sm font-hand font-bold text-slate-300">Anti-snipe window</label>
                  <div className="flex flex-wrap gap-1.5 justify-end">
                    {montraSnipes.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setMontraSnipe(sec)}
                        className={`px-2.5 py-1 rounded-md text-xs font-mono ${montraSnipe === sec ? "bg-yellow-400 text-black font-bold" : "border border-zinc-700 text-zinc-300"}`}
                      >
                        {snipeLabel(sec)}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="text-xs font-hand text-slate-400">Bot buys right after launch pay up to 99%, falling to your fee over this window; the extra goes to you. Your own dev buy and all sales never pay it.</p>
                {montraError && <p className="text-xs font-hand text-rose-300 font-bold">{montraError}</p>}
                {montraRows.length > 0 && !montraRow && <p className="text-xs font-hand text-rose-300 font-bold">This fee + window combination is not offered by Montra. Pick another window.</p>}
              </div>
            ) : chainKey === "elysium" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-base font-hand font-bold text-slate-200">Creator Trading Royalty *</label>
                  <span className="text-sm font-mono text-yellow-300 font-bold">{elyRoyaltyBps / 100}% ({elyRoyaltyBps} bps)</span>
                </div>
                <p className="text-xs font-hand text-slate-400">Your cut of every buy &amp; sell on the curve, paid in HYPE (max 2%). LOCKEY adds 0.3%. Written on-chain, can&apos;t be changed after launch.</p>
                <div className="grid grid-cols-5 gap-2.5 pt-1">
                  {[0, 50, 100, 150, 200].map((bps) => (
                    <button
                      key={bps}
                      type="button"
                      onClick={() => setElyRoyaltyBps(bps)}
                      className={`py-2 rounded-sketch font-bold font-hand transition flex flex-col items-center ${elyRoyaltyBps === bps ? "sketch-btn-primary text-slate-950" : "sketch-btn-secondary text-slate-300"}`}
                    >
                      <span className="text-base">{bps / 100}%</span>
                      <span className="text-[10px] opacity-80">Royalty</span>
                    </button>
                  ))}
                </div>
              <div className="p-4 sketch-surface space-y-1.5 text-xs font-hand text-slate-300">
                <p>Traders pay {(elyRoyaltyBps + 30) / 100}% per trade in total: {elyRoyaltyBps / 100}% to you, 0.3% to LOCKEY. Claim yours any time in the Creator Dashboard.</p>
                <p>At ~650 HYPE market cap the curve graduates: liquidity goes to a Uniswap v4 pool on Elysium and the LP is burned (locked forever).</p>
                {!elysiumLive && <p className="text-rose-300 font-bold">LOCKEY on Elysium is not deployed yet — launching opens after the contracts go live.</p>}
              </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-base font-hand font-bold text-slate-200">Trading Fee *</label>
                  {solCluster === "devnet" && <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-sky-400/10 text-sky-300 border border-sky-400/30">DEVNET</span>}
                </div>
                <p className="text-xs font-hand text-slate-400">Total fee on every curve trade, paid in SOL. Your share is collected in the Creator Dashboard.</p>
                <div className="grid grid-cols-3 gap-2.5 pt-1">
                  {(solTiers.length ? solTiers : [{ feeBps: 100, total: 1, creator: 0.304, platform: 0.496, live: false }]).map((t) => (
                    <button
                      key={t.feeBps}
                      type="button"
                      disabled={!t.live}
                      onClick={() => setSolFeeBps(t.feeBps)}
                      className={`py-2 rounded-sketch font-hand transition flex flex-col items-center disabled:opacity-40 ${
                        solFeeBps === t.feeBps ? "sketch-btn-primary text-slate-950 font-bold" : "sketch-btn-secondary text-slate-300"
                      }`}
                    >
                      <span className="text-base font-bold">{t.total}%</span>
                      <span className="text-[10px] opacity-80">you get {t.creator}%</span>
                    </button>
                  ))}
                </div>
                {!solTiers.some((t) => t.live) && <p className="text-xs font-hand text-rose-300 font-bold">Solana launching opens after the LOCKEY fee configs are created (admin).</p>}
              </div>
            )}

            <div>
              <label className="block text-base font-hand font-bold text-slate-200 mb-1">
                Project Description (Optional)
              </label>
              <textarea
                rows={3}
                placeholder="Tell the story of your meme token and community vision..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-4 py-2.5 sketch-inset text-sm font-hand text-white placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            {/* Pinata IPFS Image Upload Zone in Sketch Style */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-base font-hand font-bold text-slate-200">
                  Token Logo / Image
                </label>
                {imageUrl && (
                  <span className="text-xs font-hand text-emerald-400 font-bold flex items-center space-x-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Image Ready</span>
                  </span>
                )}
              </div>

              {imagePreview ? (
                <div className="relative sketch-surface p-4 flex items-center space-x-4">
                  <div className="relative w-16 h-16 rounded-sketch overflow-hidden bg-[#061426] border-2 border-sky-400 shrink-0 flex items-center justify-center shadow-sketch-sm">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={imagePreview}
                      alt="Token Preview"
                      className="w-full h-full object-cover rounded-sketch"
                    />
                    {isUploadingImage && (
                      <div className="absolute inset-0 bg-black/70 flex items-center justify-center">
                        <Loader2 className="w-6 h-6 text-sky-400 animate-spin" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-1">
                    <p className="text-sm font-hand font-bold text-white truncate">
                      {imageFile?.name || "Uploaded Image"}
                    </p>
                    {isUploadingImage ? (
                      <p className="text-xs font-hand text-sky-300 flex items-center space-x-1">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Uploading image...</span>
                      </p>
                    ) : imageUrl ? (
                      <p className="text-[11px] font-mono text-emerald-400 truncate">
                        {imageUrl}
                      </p>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    disabled={isUploadingImage}
                    className="p-1.5 sketch-btn-secondary text-slate-400 hover:text-rose-400"
                    title="Remove image"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div
                  onDrop={handleDrop}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  className={`relative border-2 border-dashed rounded-xl p-6 text-center transition cursor-pointer ${
                    isDragging
                      ? "border-yellow-400 bg-yellow-400/10"
                      : "border-zinc-750 hover:border-yellow-400/80 bg-zinc-950/60"
                  }`}
                >
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                    onChange={handleImageSelect}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    disabled={isUploadingImage}
                  />
                  <div className="flex flex-col items-center justify-center space-y-2 pointer-events-none">
                    <div className="w-12 h-12 rounded-sketch sketch-btn-primary flex items-center justify-center text-slate-950">
                      <UploadCloud className="w-6 h-6" />
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-base font-hand font-bold text-white">
                        Drag &amp; drop logo image here, or <span className="text-sky-400 underline">browse files</span>
                      </p>
                      <p className="text-xs font-hand text-slate-400">
                        PNG, JPG, WebP, GIF up to 5MB
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {uploadError && (
                <p className="mt-2 text-xs font-hand text-rose-400 flex items-center space-x-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{uploadError}</span>
                </p>
              )}

              {/* Alternative: an image that is already online (IPFS or a public https link) */}
              <input
                type="text"
                placeholder="…or paste an image link (ipfs://… or https://…)"
                value={logoLink}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  setLogoLink(e.target.value);
                  setImageFile(null);
                  setImageUrl(v);
                  setImagePreview(v ? logoDisplayUrl(v) : null);
                  setUploadError(v ? logoProblem(v) : null);
                }}
                className="mt-2 w-full px-4 py-2 sketch-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] font-hand text-slate-500">The image is saved on-chain at launch and can&apos;t be changed later.</p>
            </div>

            {/* Social Links */}
            <div className="space-y-3 pt-2">
              <label className="block text-base font-hand font-bold text-slate-200">
                Social Links &amp; Community
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="relative">
                  <Globe className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                  <input
                    type="url"
                    placeholder="Website URL"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 sketch-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>
                <div className="relative">
                  <span className="text-slate-500 font-bold absolute left-3.5 top-2 text-xs">𝕏</span>
                  <input
                    type="text"
                    placeholder="Twitter / X"
                    value={twitter}
                    onChange={(e) => setTwitter(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 sketch-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>
                <div className="relative">
                  <Send className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    placeholder="Telegram"
                    value={telegram}
                    onChange={(e) => setTelegram(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 sketch-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>
                <div className="relative">
                  <MessageSquare className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    placeholder="Discord"
                    value={discord}
                    onChange={(e) => setDiscord(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 sketch-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Optional Dev Buy Section */}
            {chainKey === "ink" ? (
              <InkDevBuy
                value={inkBuy} unit={inkBuyUnit} wei={inkBuyWei} cap={inkBuyCap} openingMcap={inkOpeningMcap} error={inkBuyError} toUsd={inkUsd}
                balance={userEthBalance?.value} launchFee={currentLaunchFee} ethUsdX18={inkEthUsd} onValue={setInkBuy} onUnit={setInkBuyUnit}
              />
            ) : (
            <div className="pt-4 border-t border-zinc-800 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-base font-hand font-bold text-slate-200 flex items-center space-x-1.5">
                  <Coins className="w-4 h-4 text-yellow-300" />
                  <span>Initial Dev Buy (Optional)</span>
                </label>
                <span className="text-xs text-slate-400 font-mono">
                  Balance: {isEvm
                    ? (userEthBalance ? `${Number(formatUnits(userEthBalance.value, 18)).toFixed(4)} ${unit}` : `0.00 ${unit}`)
                    : (solBalance !== null ? `${solBalance.toFixed(4)} SOL` : "— SOL")}
                </span>
              </div>
              
              <p className="text-xs font-hand text-slate-400 leading-relaxed">
                {chainKey === "robinhood"
                  ? ponsVersion === 3
                    ? <>Opening buy in the same transaction via Pons v3 <code>launchTokenInstant</code> (no snipe tax, no fees).</>
                    : <>Purchase tokens atomically during deployment via Pons v2 <code>launchAndBuy</code> router (snipe tax free).</>
                  : "Buy your own coin in the same transaction as the launch, before anyone else can (no snipe tax for the creator)."}
              </p>

              <div className="relative">
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  placeholder={`0.0 (${unit})`}
                  value={devBuyAmount}
                  onChange={(e) => setDevBuyAmount(e.target.value)}
                  className="w-full px-4 py-2.5 sketch-inset text-sm text-white font-mono placeholder:text-slate-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!isEvm) {
                      if (solBalance && solBalance > 0.05) setDevBuyAmount((solBalance - 0.05).toFixed(4));
                      return;
                    }
                    if (userEthBalance && userEthBalance.value > currentLaunchFee) {
                      const safeMax = userEthBalance.value - currentLaunchFee - parseUnits("0.001", 18);
                      if (safeMax > 0n) {
                        setDevBuyAmount(formatUnits(safeMax, 18));
                      }
                    }
                  }}
                  className="absolute right-3 top-2 px-3 py-0.5 text-xs font-hand font-bold sketch-btn-secondary text-sky-300"
                >
                  MAX
                </button>
              </div>
            </div>
            )}

            {/* Protocol Cost Summary Note */}
            <div className="p-4 sketch-surface space-y-2 text-xs font-hand">
              <div className="flex justify-between items-center text-slate-300 text-sm">
                <span className="flex items-center space-x-1.5">
                  <Info className="w-4 h-4 text-sky-400" />
                  <span>{chainKey === "robinhood" ? "Pons Protocol Launch Fee" : chainKey === "ink" ? "Hookit Launch Fee (plus gas)" : chainKey === "elysium" ? "LOCKEY Launch Fee (gas only)" : chainKey === "montra" ? "Montra Launch Fee (gas only)" : "LOCKEY Launch Fee (rent ~0.03 SOL)"}</span>
                </span>
                <span className="font-mono font-bold text-white">
                  {formatUnits(currentLaunchFee, 18)} {unit}
                </span>
              </div>
              {parsedDevBuy > 0n && (
                <div className="flex justify-between items-center text-slate-300 text-sm">
                  <span>Initial Dev Buy</span>
                  <span className="font-mono font-bold text-yellow-300">
                    {formatUnits(parsedDevBuy, 18)} {unit}
                  </span>
                </div>
              )}
              <div className="flex justify-between items-center text-slate-200 pt-2 border-t border-slate-700 text-sm">
                <span className="font-bold">Total {unit} Required</span>
                <span className="font-mono font-bold text-emerald-400 text-base">
                  {formatUnits(totalRequiredEth, 18)} {unit}
                </span>
              </div>
            </div>

            {isInsufficientEth && (
              <div className="p-3 sketch-card border-rose-500/40 text-rose-300 text-xs font-hand font-bold flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Insufficient {unit} balance for {chainKey === "ink" ? "launch fee + dev buy on Ink" : "launch fee + dev buy"}.</span>
              </div>
            )}

            {errorMessage && (
              <div className="p-4 sketch-card border-rose-500/40 text-rose-300 text-xs font-hand font-bold flex items-start space-x-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || isWaitingTx || multiBusy || isUploadingImage || isCheckingLogo || isInsufficientEth || !walletReady || !chainOpen}
              className="w-full py-3.5 sketch-btn-primary text-slate-950 font-bold text-xl flex items-center justify-center space-x-2 disabled:opacity-50"
            >
              {multiBusy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>{multi.step || "Launching..."}</span>
                </>
              ) : isSubmitting || isWaitingTx ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>{isSubmitting ? "Waiting for Wallet Approval..." : "Deploying to Robinhood Chain..."}</span>
                </>
              ) : !walletReady ? (
                <span>{isEvm ? "Connect Wallet First" : "Connect a Solana Wallet First"}</span>
              ) : !chainOpen ? (
                <span>Not open on this chain yet</span>
              ) : (
                <>
                  <Rocket className="w-6 h-6" />
                  <span>Launch Token ({formatUnits(totalRequiredEth, 18)} {unit})</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Right Column: Live Card Preview */}
        <div className="lg:col-span-5 space-y-6 lg:sticky lg:top-24">
          <div className="p-6 space-y-4 relative bg-[#121318] border border-zinc-800 rounded-2xl shadow-sm">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <span className="text-sm font-semibold text-yellow-400 uppercase tracking-wider flex items-center space-x-1.5">
                <Sparkles className="w-4 h-4 text-yellow-400" />
                <span>Token Card Preview</span>
              </span>
              <span className="text-xs font-mono px-2 py-0.5 rounded-md bg-yellow-400/10 text-yellow-400 border border-yellow-400/30">
                Live Draft
              </span>
            </div>

            <div className="flex items-start space-x-4 pt-1">
              <div className="w-16 h-16 rounded-xl overflow-hidden bg-zinc-950 border border-yellow-500/40 shrink-0 flex items-center justify-center p-1">
                {imagePreview ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={imagePreview} alt="Preview" className="w-full h-full object-cover rounded-lg" />
                ) : (
                  <span className="text-2xl">🪙</span>
                )}
              </div>
              <div className="min-w-0">
                <h3 className="text-xl font-bold text-white truncate">
                  {name.trim() || "Your Token Name"}
                </h3>
                <span className="text-xs px-2.5 py-0.5 rounded-md bg-yellow-400/10 text-yellow-400 font-mono font-bold uppercase border border-yellow-400/30">
                  ${symbol.trim() || "TICKER"}
                </span>
              </div>
            </div>

            <p className="text-sm font-hand text-slate-300 line-clamp-3 leading-relaxed">
              {description.trim() || "Your token description will appear here on Lockey Token Explorer..."}
            </p>

            <div className="p-3 sketch-surface space-y-2 text-xs font-hand">
              <div className="flex justify-between items-center text-slate-300">
                <span>Total Token Supply:</span>
                <span className="font-mono font-bold text-white">1,000,000,000</span>
              </div>
              <div className="flex justify-between items-center text-slate-300">
                <span>Creator Royalty:</span>
                <span className="font-mono font-bold text-yellow-300">
                  {chainKey === "robinhood" ? `${creatorFeePercent}%` : chainKey === "ink" ? (hookitPreset === "builder" ? "0.6% + 2% vested" : `${inkCreatorPct}%`) : chainKey === "elysium" ? `${elyRoyaltyBps / 100}%` : chainKey === "montra" ? `${montraRow?.creatorPct ?? "—"}%` : `${solTiers.find((t) => t.feeBps === solFeeBps)?.creator ?? "—"}%`}
                </span>
              </div>
              <div className="flex justify-between items-center text-slate-300">
                <span>Royalty Recipient:</span>
                <span className="font-mono font-bold text-white">
                  {(() => { const r = (chainKey === "robinhood" ? feeRecipient.trim() : "") || (isEvm ? address : sol.address) || ""; return r ? `${r.slice(0, 6)}…${r.slice(-4)}` : "your wallet"; })()}
                </span>
              </div>
              <div className="flex justify-between items-center text-slate-300">
                <span>Curve Graduation Target:</span>
                <span className="font-mono font-bold text-emerald-400">
                  {chainKey === "robinhood" ? "4.2 ETH (Uniswap v4)" : chainKey === "ink" ? "none: Uniswap v4 pool from block one" : chainKey === "elysium" ? "650 HYPE MC (Uniswap v4)" : chainKey === "montra" ? "none: Uniswap v4 pool from block one" : "~86 SOL raised (Meteora)"}
                </span>
              </div>
            </div>

            <div className="pt-2 text-center text-xs font-hand text-slate-400">
              {chainKey === "ink" ? "After launch, the token page opens on hookit.fun" : "✏️ This token will be exclusively tracked on Lockey Explorer"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
