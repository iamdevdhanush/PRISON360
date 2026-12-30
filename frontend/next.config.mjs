/** @type {import('next').NextConfig} */
const backendTarget = process.env.BACKEND_INTERNAL_URL || "http://127.0.0.1:8000";
const enableLocalProxy =
  Boolean(process.env.BACKEND_INTERNAL_URL) || !process.env.NEXT_PUBLIC_API_BASE_URL;

const nextConfig = {
  reactStrictMode: true,
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts"],
  },
  async rewrites() {
    if (!enableLocalProxy) return [];
    return [
      {
        source: "/api/v1/:path*",
        destination: `${backendTarget}/api/v1/:path*`,
      },
      {
        source: "/api/integration/:path*",
        destination: `${backendTarget}/api/integration/:path*`,
      },
    ];
  },
};

export default nextConfig;
