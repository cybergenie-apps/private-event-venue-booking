import type { NextConfig } from "next";
import { assertDemoOverrides, readLocalEnv } from "./scripts/demo-env.mjs";

const local = readLocalEnv();
if (local?.INTEGRATIONS_MODE === "demo") assertDemoOverrides(local);

const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        source: "/embed",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default config;
