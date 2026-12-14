import type { NextConfig } from "next";

// O navegador fala com a API pela mesma origem do painel (`/api/*` → API): o cookie de sessão
// fica first-party e não depende de CORS nem de SameSite entre portas.
const apiUrl = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
};

export default nextConfig;
