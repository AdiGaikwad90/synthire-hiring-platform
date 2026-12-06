/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Built so they can be sent to Sentry; scripts/sourcemaps.sh deletes them
  // before a deploy, so the site never serves them (SYN-095).
  productionBrowserSourceMaps: true,
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  // Security headers are NOT set here: the Cloudflare Pages build ignores
  // `headers()`, which left production with none (SYN-060). They are applied
  // to every page by middleware.ts, from lib/security-headers.ts.
}

export default nextConfig
