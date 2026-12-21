import type { NextConfig } from "next";

// cacheComponents is deliberately off: it forbids `export const runtime`, which /mcp needs ('nodejs').
const nextConfig: NextConfig = { experimental: { agentUpgrade: false } };

export default nextConfig;
