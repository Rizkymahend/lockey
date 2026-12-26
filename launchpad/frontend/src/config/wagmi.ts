import { http, createConfig } from "wagmi";
import { injected } from "wagmi/connectors/injected";
import { robinhoodChain, elysiumChain } from "./chain";
import { inkChain } from "./ink";

export const wagmiConfig = createConfig({
  chains: [robinhoodChain, elysiumChain, inkChain],
  connectors: [
    injected(),
  ],
  transports: {
    // in the browser every read goes through our own /api/rpc (the official RPC is blocked on some networks)
    [robinhoodChain.id]: http(
      typeof window !== "undefined"
        ? `${window.location.origin}/api/rpc`
        : process.env.NEXT_PUBLIC_RPC_URL || "https://rpc.mainnet.chain.robinhood.com",
      { batch: { batchSize: 20, wait: 16 }, retryCount: 2 }
    ),
    [elysiumChain.id]: http(
      typeof window !== "undefined"
        ? `${window.location.origin}/api/rpc-ely`
        : process.env.NEXT_PUBLIC_ELY_RPC_URL || "https://rpc.elysium.kinetiq.xyz",
      { batch: { batchSize: 20, wait: 16 }, retryCount: 2 }
    ),
    [inkChain.id]: http(
      typeof window !== "undefined" ? `${window.location.origin}/api/rpc-ink` : inkChain.rpcUrls.default.http[0],
      { batch: { batchSize: 20, wait: 16 }, retryCount: 2 }
    ),
  },
  ssr: true,
});

