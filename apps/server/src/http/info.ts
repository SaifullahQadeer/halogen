import fs from "node:fs";
import os from "node:os";
import type { ServerInfo } from "@halogen/shared";

let cachedVersion: string | null = null;
/** Version of the server package (apps/server/package.json). */
export const serverVersion = (): string => {
  if (cachedVersion) return cachedVersion;
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version?: string };
    cachedVersion = pkg.version ?? "0.0.0";
  } catch {
    cachedVersion = "0.0.0";
  }
  return cachedVersion;
};

/** Written by `npm run share` (scripts/share.mjs) once Hostinger Preview prints the public link. */
export const PUBLIC_URL_FILE = new URL("../../.public-url", import.meta.url);

/**
 * The public https link friends open (Hostinger Preview), or none. Read per
 * request: the share script writes it after the server is already up.
 */
export const publicUrls = (): string[] => {
  const env = process.env.HALOGEN_PUBLIC_URL?.trim();
  if (env) return [env];
  try {
    const u = fs.readFileSync(PUBLIC_URL_FILE, "utf8").trim();
    return /^https:\/\//.test(u) ? [u] : [];
  } catch {
    return [];
  }
};

export const serverInfo = (port: number, clientServed: boolean): ServerInfo => ({
  name: os.hostname(),
  port,
  urls: publicUrls(),
  version: serverVersion(),
  clientServed,
});
