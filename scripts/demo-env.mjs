import { existsSync, readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { parseEnv } from "node:util";

const envPath = ".env.local";
const connectionKeys = [
  "INTEGRATIONS_MODE",
  "APP_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
];

export function isLoopbackHttpUrl(value) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return !!url && ["http:", "https:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.username && !url.password;
}

export function readLocalEnv() {
  return existsSync(envPath) ? parseEnv(readFileSync(envPath,"utf8")) : undefined;
}

export function assertDemoOverrides(expected) {
  for (const key of connectionKeys) {
    if (process.env[key] !== undefined && process.env[key] !== expected[key]) {
      throw new Error("Unset " + key + " in this shell before running the local demo.");
    }
  }
  if (process.env.VERCEL_ENV === "production") {
    throw new Error("The local demo cannot run with VERCEL_ENV set to production.");
  }
}

export function loadDemoEnv() {
  const local = readLocalEnv();
  if (local?.INTEGRATIONS_MODE !== "demo" || !isLoopbackHttpUrl(local.APP_URL) ||
      !isLoopbackHttpUrl(local.NEXT_PUBLIC_SUPABASE_URL) || !local.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      !local.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Tests require a seeded loopback demo. Run node scripts/local.mjs first.");
  }
  assertDemoOverrides(local);
  loadEnvFile(envPath);
}
