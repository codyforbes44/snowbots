import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite ships WASM + data files; sharp and c2pa-node are native addons. None may be bundled.
  serverExternalPackages: ["@electric-sql/pglite", "postgres", "sharp", "@contentauth/c2pa-node"],
  // Comfy workflow graphs are read from disk at runtime; make sure serverless bundles include them.
  outputFileTracingIncludes: { "/**": ["./comfy-workflows/**/*.json"] },
};

export default nextConfig;
