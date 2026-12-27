import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { loadDemoEnv } from "./scripts/demo-env.mjs";
import { appOrigin } from "./lib/database";

loadDemoEnv();
const url = new URL(appOrigin());
if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname)) {
  throw new Error("Browser tests require APP_URL on HTTP with 127.0.0.1 or [::1].");
}
const host = url.hostname === "[::1]" ? "::1" : "127.0.0.1";
const server = existsSync(".next/BUILD_ID") ? "start" : "dev";

export default defineConfig({
  testDir:"tests/browser",
  fullyParallel:false,
  workers:1,
  timeout:120000,
  expect:{timeout:10000},
  reporter:[["list"],["html",{open:"never"}]],
  use:{
    baseURL:url.origin,headless:true,actionTimeout:12000,navigationTimeout:25000,trace:"retain-on-failure",screenshot:"only-on-failure",
    viewport:{width:1360,height:940},
    channel:process.env.PLAYWRIGHT_CHROME === "1" ? "chrome" : undefined,
    launchOptions:process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:undefined,
  },
  webServer:{
    command:`npm run ${server} -- --hostname ${host} --port ${url.port || "80"}`,
    wait:{stdout:/Ready in/},timeout:120000,reuseExistingServer:false,
    stdout:"pipe",stderr:"pipe",
  },
});
