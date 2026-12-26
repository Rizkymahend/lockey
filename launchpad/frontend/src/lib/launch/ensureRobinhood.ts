import { robinhoodChain } from "@/config/chain";

type SwitchChain = (args: { chainId: typeof robinhoodChain.id }) => Promise<{ id: number }>;

/** Moves the wallet to Robinhood Chain (adding it if missing). Throws a readable error, so nothing is sent on another network. */
export async function ensureRobinhood(switchChainAsync: SwitchChain): Promise<void> {
  try {
    const chain = await switchChainAsync({ chainId: robinhoodChain.id });
    if (chain.id === robinhoodChain.id) return;
  } catch (err: unknown) {
    console.error("Network switch failed:", err);
  }
  throw new Error(`Your wallet is not on Robinhood Chain (ID ${robinhoodChain.id}). Nothing was sent. Switch the network in your wallet, then try again.`);
}
