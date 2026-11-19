import fs from "node:fs";
import os from "node:os";
import type { ServerInfo } from "@halogen/shared";

export interface LanAddress {
  address: string;
  /** OS interface name (e.g. "Wi-Fi", "Ethernet", "vEthernet (WSL)"). */
  iface: string;
  /** Looks like a virtual adapter (Hyper-V, WSL, VirtualBox, VMware, Docker, VPN). */
  virtual: boolean;
}

const VIRTUAL_RE = /(vethernet|virtualbox|vmware|vmnet|hyper-v|wsl|docker|vbox|loopback|tailscale|zerotier|hamachi|bluetooth|\b(tap|tun|utun)\d*\b)/i;

/** Private ranges first (192.168/16, 10/8, 172.16/12), then anything else; link-local is dropped. */
const rank = (a: LanAddress) => {
  const [o1, o2] = a.address.split(".").map(Number);
  const privateRange = o1 === 192 && o2 === 168 ? 0 : o1 === 10 ? 1 : o1 === 172 && o2 >= 16 && o2 <= 31 ? 2 : 3;
  return (a.virtual ? 10 : 0) + privateRange;
};

/** Every non-internal IPv4 address of this machine, most likely LAN address first. */
export const lanAddresses = (): LanAddress[] => {
  const out: LanAddress[] = [];
  for (const [iface, list] of Object.entries(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      const v4 = ni.family === "IPv4" || (ni.family as unknown) === 4;
      if (!v4 || ni.internal) continue;
      if (ni.address.startsWith("169.254.")) continue; // link-local: no DHCP lease, unreachable
      out.push({ address: ni.address, iface, virtual: VIRTUAL_RE.test(iface) });
    }
  }
  return out.sort((a, b) => rank(a) - rank(b));
};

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

/** http://<lan-ip>:<port>/ for each LAN address (only when the server listens beyond loopback). */
export const lanUrls = (port: number) => (lanReachable ? lanAddresses().map((a) => `http://${a.address}:${port}/`) : []);

/** Set by index.ts from the bind address: false when bound to 127.0.0.1 only. */
let lanReachable = true;
export const setLanReachable = (on: boolean) => {
  lanReachable = on;
};

/** Public link first (works from anywhere), then LAN addresses (same Wi-Fi). */
export const serverInfo = (port: number, clientServed: boolean): ServerInfo => ({
  name: os.hostname(),
  port,
  urls: [...publicUrls(), ...lanUrls(port)],
  version: serverVersion(),
  clientServed,
});
