import type { NextConfig } from "next";

// Site de apresentação: HTML estático (`out/`), servido por qualquer servidor de arquivos.
const nextConfig: NextConfig = {
  output: "export",
  poweredByHeader: false,
  devIndicators: false,
  images: { unoptimized: true },
  trailingSlash: true,
};

export default nextConfig;
