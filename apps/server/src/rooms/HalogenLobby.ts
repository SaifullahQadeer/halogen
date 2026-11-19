import { LobbyRoom, type Client } from "@colyseus/core";
import type { GroupInvite, PresenceEntry } from "@halogen/shared";

type LobbyOptions = Parameters<LobbyRoom["onJoin"]>[1];

const NAME_RE = /[^\p{L}\p{N} _\-.]/gu;
const NAME_MAX = 16;

/** Same character rules as arena callsigns: letters, digits, space, _ - . ; max 16; default "Operator". */
export const cleanName = (raw: unknown): string => {
  if (typeof raw !== "string") return "Operator";
  const name = raw.replace(NAME_RE, "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX).trim();
  return name || "Operator";
};

/**
 * Lobby channel = Colyseus' LobbyRoom (live, push-updated arena listing via
 * "rooms" / "+" / "-") plus presence: everyone sitting in the menus. The full
 * PresenceEntry[] goes out as "presence" on every join, leave and rename (the
 * list is tiny on a LAN, so no deltas). Join options: { name }; rename with the
 * client message "name" { name }.
 */
export class HalogenLobby extends LobbyRoom {
  private roster = new Map<string, PresenceEntry>();
  /** Last invite time per sender→target pair (one invite per 3 s, so nobody can be spammed). */
  private lastInvite = new Map<string, number>();

  override async onCreate(options: unknown) {
    await super.onCreate(options);
    this.onMessage("name", (client: Client, msg: unknown) => {
      const entry = this.roster.get(client.sessionId);
      if (!entry) return;
      const name = cleanName((msg as { name?: unknown } | null)?.name);
      if (name === entry.name) return;
      entry.name = name;
      this.broadcastPresence();
    });
    // A group host invites someone from the presence list: forwarded to that player only.
    this.onMessage("invite", (client: Client, msg: unknown) => {
      const m = msg as { to?: unknown; roomId?: unknown } | null;
      const from = this.roster.get(client.sessionId);
      if (!from || typeof m?.to !== "string" || typeof m.roomId !== "string" || !/^[\w-]{4,32}$/.test(m.roomId)) return;
      if (m.to === client.sessionId || !this.roster.has(m.to)) return;
      const key = `${client.sessionId}>${m.to}`;
      const now = Date.now();
      if (now - (this.lastInvite.get(key) ?? 0) < 3000) return;
      this.lastInvite.set(key, now);
      const target = this.clients.find((c) => c.sessionId === m.to);
      const invite: GroupInvite = { fromId: client.sessionId, fromName: from.name, roomId: m.roomId };
      target?.send("invite", invite);
    });
    // "In a private group" flag for the presence list (null clears it).
    this.onMessage("status", (client: Client, msg: unknown) => {
      const entry = this.roster.get(client.sessionId);
      if (!entry) return;
      const g = (msg as { group?: unknown } | null)?.group;
      const group = typeof g === "string" && /^[\w-]{4,32}$/.test(g) ? g : undefined;
      if (group === entry.group) return;
      if (group) entry.group = group;
      else delete entry.group;
      this.broadcastPresence();
    });
  }

  override onJoin(client: Client, options: LobbyOptions & { name?: unknown }) {
    super.onJoin(client, options);
    const name = options && !Array.isArray(options) ? options.name : undefined;
    this.roster.set(client.sessionId, { id: client.sessionId, name: cleanName(name), since: Date.now() });
    // The newcomer gets the list directly (it is still joining); everyone else by broadcast.
    const list = this.presenceList();
    client.send("presence", list);
    this.broadcast("presence", list, { except: client });
  }

  override onLeave(client: Client) {
    super.onLeave(client);
    for (const k of this.lastInvite.keys()) if (k.startsWith(`${client.sessionId}>`) || k.endsWith(`>${client.sessionId}`)) this.lastInvite.delete(k);
    if (this.roster.delete(client.sessionId)) this.broadcastPresence();
  }

  private presenceList(): PresenceEntry[] {
    return [...this.roster.values()].map((e) => ({ ...e }));
  }

  private broadcastPresence() {
    this.broadcast("presence", this.presenceList());
  }
}
