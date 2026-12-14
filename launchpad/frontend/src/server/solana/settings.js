// Everything the LOCKEY Solana admin controls (data/solana/settings.json).
import { store } from "./store.js";
import { CURVE_DEFAULTS, TIERS } from "./curve.js";

export const settings = store("settings.json", {
  // one on-chain Meteora DBC config per fee tier, all created by the admin's own wallet:
  // { "100": { address, feeWallet, curve, at }, "150": …, "200": … }
  configs: {},
  pendingConfig: null, // { tier, address, feeWallet, curve, at } while a creation tx is being signed
  curve: { ...CURVE_DEFAULTS }, // market caps used for configs not created yet (fees come from TIERS)
  site: { banner: "", bannerTone: "info", launching: true, x: "" },
  hidden: {}, // mint -> { reason, at }
  featured: {}, // mint -> { note, at }
});

// older single-config layout → configs map
{
  const d = settings.data;
  d.configs ||= {};
  if (d.config?.address) { const t = String(d.config.curve?.feeBps || 100); d.configs[t] ||= d.config; }
  if ("config" in d) { delete d.config; settings.flushNow(); }
}

export const isHidden = (mint) => Boolean(settings.data.hidden[String(mint)]);
export const configOf = (feeBps) => settings.data.configs[String(feeBps)] || null;
export const liveTiers = () => TIERS.filter((t) => configOf(t.feeBps)?.address).map((t) => t.feeBps);
export const configAddresses = () => liveTiers().map((b) => configOf(b).address);
export const feeWallet = () => configOf(liveTiers()[0])?.feeWallet || "";
