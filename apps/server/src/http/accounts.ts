import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Player accounts: a profile per player with a name and career stats, kept in a JSON file (DATA_DIR/profiles.json, a Docker
 * volume in production). A player is a guest until they sign in with Google; either way the browser holds a random secret
 * token (only its SHA-256 is stored). Google sign-in links the Google id (`sub`) to the profile so the stats follow the
 * player to any device. Only the id and the display name are kept from Google: no e-mail address, no picture.
 */
export interface Stats {
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  shots: number;
  hits: number;
  score: number;
}

export interface Profile {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number;
  /** SHA-256 of the browser token(s) that act as this profile. */
  tokens: string[];
  /** Google account id once signed in. */
  sub?: string;
  stats: Stats;
}

/** What a client may see of a profile. */
export interface PublicProfile {
  id: string;
  name: string;
  signedIn: boolean;
  stats: Stats;
}

interface Db {
  profiles: Record<string, Profile>;
  bySub: Record<string, string>;
}

const NAME_RE = /[^\p{L}\p{N} _\-.]/gu;
export const cleanName = (raw: unknown): string => (typeof raw === "string" ? raw.replace(NAME_RE, "").replace(/\s+/g, " ").trim().slice(0, 16).trim() : "");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const emptyStats = (): Stats => ({ matches: 0, wins: 0, kills: 0, deaths: 0, assists: 0, headshots: 0, shots: 0, hits: 0, score: 0 });

export class ProfileStore {
  private db: Db = { profiles: {}, bySub: {} };
  private byToken = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly file: string | null;

  constructor(dir: string | null) {
    this.file = dir ? path.join(dir, "profiles.json") : null;
    if (this.file) {
      try {
        fs.mkdirSync(dir!, { recursive: true });
        if (fs.existsSync(this.file)) this.db = { profiles: {}, bySub: {}, ...JSON.parse(fs.readFileSync(this.file, "utf8")) };
      } catch (err) {
        console.error("[halogen] profiles could not be read, starting empty:", err);
      }
    }
    for (const p of Object.values(this.db.profiles)) for (const t of p.tokens) this.byToken.set(t, p.id);
  }

  private save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        const tmp = `${this.file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.db));
        fs.renameSync(tmp, this.file!);
      } catch (err) {
        console.error("[halogen] profiles could not be saved:", err);
      }
    }, 800);
    this.timer.unref?.();
  }

  /** Write now (shutdown, tests). */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.db));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  get count() {
    return Object.keys(this.db.profiles).length;
  }

  /** The profile behind a browser token, or null. */
  byTokenValue(token: unknown): Profile | null {
    if (typeof token !== "string" || token.length < 16 || token.length > 128) return null;
    const id = this.byToken.get(sha(token));
    return id ? (this.db.profiles[id] ?? null) : null;
  }

  private issue(p: Profile): string {
    const token = randomBytes(24).toString("base64url");
    p.tokens.push(sha(token));
    if (p.tokens.length > 8) p.tokens.shift();
    this.byToken.set(sha(token), p.id);
    return token;
  }

  /** A fresh guest profile and its token. */
  create(name: string): { profile: Profile; token: string } {
    const profile: Profile = { id: randomBytes(9).toString("base64url"), name: cleanName(name) || "Operator", createdAt: Date.now(), lastSeen: Date.now(), tokens: [], stats: emptyStats() };
    this.db.profiles[profile.id] = profile;
    const token = this.issue(profile);
    this.save();
    return { profile, token };
  }

  rename(p: Profile, name: string) {
    const n = cleanName(name);
    if (n.length >= 3 && n !== p.name) {
      p.name = n;
      this.save();
    }
  }

  touch(p: Profile) {
    p.lastSeen = Date.now();
    this.save();
  }

  /**
   * Google sign-in: the profile already linked to `sub` (the guest profile's stats are added to it when it is another one),
   * otherwise the guest profile itself is linked, otherwise a new one.
   */
  signIn(sub: string, displayName: string, guest: Profile | null): { profile: Profile; token: string } {
    const linkedId = this.db.bySub[sub];
    let profile = linkedId ? this.db.profiles[linkedId] : undefined;
    if (!profile) {
      profile = guest && !guest.sub ? guest : this.create(displayName).profile;
      profile.sub = sub;
      this.db.bySub[sub] = profile.id;
      if (profile.name === "Operator" && cleanName(displayName).length >= 3) profile.name = cleanName(displayName);
    } else if (guest && guest.id !== profile.id && !guest.sub) {
      for (const k of Object.keys(profile.stats) as (keyof Stats)[]) profile.stats[k] += guest.stats[k];
      guest.stats = emptyStats();
    }
    const token = this.issue(profile);
    this.touch(profile);
    return { profile, token };
  }

  /** Add a finished match to a profile. */
  record(id: string, d: Partial<Stats>) {
    const p = this.db.profiles[id];
    if (!p) return;
    for (const k of Object.keys(d) as (keyof Stats)[]) p.stats[k] += Math.max(0, Math.round(d[k] ?? 0));
    p.stats.matches += 1;
    p.lastSeen = Date.now();
    this.save();
  }

  view(p: Profile): PublicProfile {
    return { id: p.id, name: p.name, signedIn: !!p.sub, stats: p.stats };
  }
}

/** Verify a Google ID token with Google's own endpoint; the audience must be our client id. */
export const verifyGoogle = async (credential: string, clientId: string): Promise<{ sub: string; name: string } | null> => {
  if (!clientId || typeof credential !== "string" || credential.length > 4096) return null;
  try {
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const c = (await r.json()) as { aud?: string; sub?: string; name?: string; iss?: string; exp?: string };
    if (c.aud !== clientId || !c.sub || !/^(https:\/\/)?accounts\.google\.com$/.test(c.iss ?? "")) return null;
    if (Number(c.exp) * 1000 < Date.now()) return null;
    return { sub: c.sub, name: c.name ?? "" };
  } catch {
    return null;
  }
};

const readJson = (req: IncomingMessage): Promise<Record<string, unknown> | null> =>
  new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 8192) {
        req.destroy();
        resolve(null);
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        resolve(v && typeof v === "object" ? (v as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });

/** Requests per minute per address (the API is tiny; this only stops a flood). */
const hits = new Map<string, { n: number; t: number }>();
const limited = (ip: string) => {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000) {
    hits.set(ip, { n: 1, t: now });
    if (hits.size > 5000) hits.clear();
    return false;
  }
  return ++h.n > 60;
};

export interface ApiOptions {
  store: ProfileStore;
  googleClientId: string;
}

/** Handle /api/*: GET config, POST profile, POST google. Returns true when the request was an API call. */
export const handleApi = (req: IncomingMessage, res: ServerResponse, urlPath: string, o: ApiOptions): boolean => {
  if (!urlPath.startsWith("/api/")) return false;
  const send = (code: number, body: unknown) => {
    const data = Buffer.from(JSON.stringify(body));
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Length", data.length);
    res.setHeader("Cache-Control", "no-store");
    res.end(data);
  };
  // Tokens travel in the body, not in cookies, so any page may call the API (the dev client on another port, a LAN friend).
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return (res.statusCode = 204), res.end(), true;
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "").split(",")[0].trim();
  if (limited(ip)) return send(429, { error: "slow down" }), true;
  if (urlPath === "/api/config" && req.method === "GET") return send(200, { googleClientId: o.googleClientId }), true;
  if (req.method !== "POST" || (urlPath !== "/api/profile" && urlPath !== "/api/google")) return send(404, { error: "not found" }), true;
  void (async () => {
    const body = await readJson(req);
    if (!body) return send(400, { error: "bad request" });
    const guest = o.store.byTokenValue(body.token);
    if (urlPath === "/api/profile") {
      if (guest) {
        if (typeof body.name === "string") o.store.rename(guest, body.name);
        o.store.touch(guest);
        return send(200, { profile: o.store.view(guest) });
      }
      const made = o.store.create(typeof body.name === "string" ? body.name : "");
      return send(200, { token: made.token, profile: o.store.view(made.profile) });
    }
    const who = await verifyGoogle(String(body.credential ?? ""), o.googleClientId);
    if (!who) return send(401, { error: "Google sign-in could not be verified" });
    const done = o.store.signIn(who.sub, who.name, guest);
    send(200, { token: done.token, profile: o.store.view(done.profile) });
  })();
  return true;
};

let shared: ProfileStore | null = null;
/** The one store of this process: DATA_DIR (default /data in production; memory only otherwise, so tests write nothing). */
export const getProfiles = (): ProfileStore => (shared ??= new ProfileStore(process.env.HALOGEN_DATA_DIR ?? (process.env.NODE_ENV === "production" ? "/data" : null)));
