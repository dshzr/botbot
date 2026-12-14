import type { NextConfig } from "next";

// Topologia (docs/operacao/topologia.md): em produção o proxy reverso do domínio manda `/api/*`
// direto para a API e o resto para o Next — o Next NÃO faz proxy da API, senão todo login
// chegaria com o IP do servidor do Next (rate limit num balde só) ou com um X-Forwarded-For
// que o cliente forja. A reescrita abaixo existe só no desenvolvimento local (ou com
// `DEV_API_PROXY=1`, ex.: E2E), para o navegador falar com a API na mesma origem.
const apiUrl = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const devApiProxy = process.env.NODE_ENV !== "production" || process.env.DEV_API_PROXY === "1";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  async rewrites() {
    if (!devApiProxy) return [];
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
};

export default nextConfig;
