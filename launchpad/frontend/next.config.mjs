/** @type {import('next').NextConfig} */
const nextConfig = {
  // NEXT_DIST_DIR lets a second build run beside the live one
  distDir: process.env.NEXT_DIST_DIR || ".next",
  eslint: {
    ignoreDuringBuilds: true,
  },
  // Solana SDKs run only in the /api/sol route; load them from node_modules instead of bundling
  experimental: {
    serverComponentsExternalPackages: ["@meteora-ag/dynamic-bonding-curve-sdk", "@solana/web3.js", "@solana/spl-token", "@coral-xyz/anchor"],
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  webpack: (config) => {
    config.resolve.fallback = { fs: false, net: false, tls: false };
    config.externals.push(
      "pino-pretty",
      "lokijs",
      "encoding",
      "@base-org/account",
      "@coinbase/wallet-sdk",
      "@metamask/connect-evm",
      "@safe-global/safe-apps-sdk",
      "@safe-global/safe-apps-provider"
    );
    return config;
  },
};

export default nextConfig;
