import type { Settings } from "../core/Settings";
import { detectServerUrl, normalizeServerUrl } from "./OnlineService";

export interface AccountStats {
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
export interface AccountProfile {
  id: string;
  name: string;
  signedIn: boolean;
  stats: AccountStats;
}

const TOKEN_KEY = "halogen.token";

/**
 * The player's account on the game server: a guest profile from the first visit (a secret token kept in this browser)
 * that becomes a Google account on sign-in, so the career and name follow the player to any device. Everything fails
 * quietly: with no server reachable the game plays as before and nothing is saved.
 */
class Account {
  profile: AccountProfile | null = null;
  /** Empty until the server says Google sign-in is set up. */
  googleClientId = "";
  private settings: Settings | null = null;
  private listeners = new Set<() => void>();
  private nameTimer: ReturnType<typeof setTimeout> | null = null;

  get token(): string {
    try {
      return localStorage.getItem(TOKEN_KEY) ?? "";
    } catch {
      return "";
    }
  }
  private setToken(t: string) {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* private mode: the account lasts for this visit */
    }
  }

  onChange(l: () => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit() {
    for (const l of this.listeners) l();
  }

  private async base(): Promise<string> {
    const raw = this.settings ? normalizeServerUrl(this.settings.data.serverUrl) : "";
    return (raw || (await detectServerUrl())).replace(/^ws/i, "http");
  }

  private async call(path: string, body?: unknown): Promise<Record<string, unknown> | null> {
    try {
      const r = await fetch(`${await this.base()}${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) return null;
      return (await r.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private take(res: Record<string, unknown> | null) {
    if (!res) return false;
    if (typeof res.token === "string") this.setToken(res.token);
    if (res.profile) this.profile = res.profile as AccountProfile;
    // The account's name is the player's name (a signed-in player keeps the one they chose before).
    if (this.profile && this.settings && this.profile.name && this.profile.name !== this.settings.data.playerName && this.settings.data.nameSet === false) {
      this.settings.update((d) => ((d.playerName = this.profile!.name), (d.nameSet = true)));
    }
    this.emit();
    return true;
  }

  /** Called once the name is known: loads the server's setup and the profile (creating a guest profile the first time). */
  async init(settings: Settings) {
    this.settings = settings;
    settings.onChange((d) => {
      if (!this.profile || d.playerName === this.profile.name || !d.nameSet) return;
      if (this.nameTimer) clearTimeout(this.nameTimer);
      this.nameTimer = setTimeout(() => void this.call("/api/profile", { token: this.token, name: d.playerName }).then((r) => this.take(r)), 600);
    });
    const cfg = await this.call("/api/config");
    if (typeof cfg?.googleClientId === "string") this.googleClientId = cfg.googleClientId;
    this.take(await this.call("/api/profile", { token: this.token, name: settings.data.nameSet ? settings.data.playerName : "" }));
  }

  /** The credential Google's button hands over (an ID token); the server verifies it. */
  async signInWithGoogle(credential: string): Promise<boolean> {
    return this.take(await this.call("/api/google", { token: this.token, credential }));
  }

  signOut() {
    this.setToken("");
    this.profile = null;
    this.emit();
    // A fresh guest profile for this browser.
    if (this.settings) void this.init(this.settings);
  }
}

export const account = new Account();
