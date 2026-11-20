import type { Room } from "@colyseus/sdk";
import { MAPS, MAX_PLAYERS, Msg, TEAM_COLORS, TEAM_NAMES, teamIndex, type BotDifficulty, type GroupInvite, type JoinOptions, type LobbySettings, type MatchMode, type MatchSettings } from "@halogen/shared";
import type { Input } from "../core/Input";
import { defaultServerUrl, lastServerInfo, normalizeServerUrl, type OnlineService } from "../net/OnlineService";
import { bindingLabel, type Settings } from "../core/Settings";
import { levelOf, loadCareer } from "../core/Career";
import { BUILD_ID } from "../app/VersionCheck";
import { field, segmented, slider } from "./controls";
import { clear, escapeName, h, hex } from "./dom";
import { copyRow, displayUrl, inviteLinks } from "./share";
import { brandMark, icon } from "./Icons";
import { selectWeapon } from "./WeaponSelect";
import { loadoutPage } from "./LoadoutPage";
import { mapPlan } from "./MapPlan";
import { SettingsPanel } from "./SettingsPanel";

/** "online" is accepted for old callers and opens Home with the online server picked. */
export type Section = "play" | "online" | "loadout" | "settings";

export interface MainMenuCallbacks {
  onDeploy: (match: MatchSettings, name: string) => void;
  onJoinOnline: (room: Room) => void;
  /** Preview/load a map when it is picked in the menu (unused by Home: maps load at match start). */
  onSelectMap?: (id: string) => void;
}

/** What the menu reads from a waiting group's arena state (Colyseus schema). */
interface GroupState {
  phase?: string;
  hostId?: string;
  mode?: string;
  mapId?: string;
  botFill?: number;
  botDifficulty?: string;
  killLimit?: number;
  timeLimit?: number;
  players?: { forEach(cb: (p: { name: string; color: number; isBot: boolean; ready?: boolean }, id: string) => void): void };
}
interface GroupMember {
  id: string;
  name: string;
  color: number;
  ready: boolean;
}

const DIFF_NAME: Record<string, string> = { easy: "Recruit", normal: "Veteran", hard: "Elite" };

const MODES: { id: MatchMode; name: string; sub: string; icon: string }[] = [
  { id: "tdm", name: "Team Deathmatch", sub: "Eliminate the enemy team", icon: "team" },
  { id: "ffa", name: "Free For All", sub: "Everyone for themselves", icon: "skull" },
];

/**
 * Lobby: top bar (brand, tabs, profile), game modes and featured map on the
 * left, the operator in the centre of the live 3D stage, the squad lobby and
 * the Play button on the right. Everything online happens on Home: quick
 * play, private groups (invite players who are online, or share the code)
 * and joining by code. Loadout and Settings switch to a full-width page.
 */
export class MainMenu {
  readonly el: HTMLElement;
  private panel: HTMLElement;
  private navButtons = new Map<Section, HTMLButtonElement>();
  private section: Section = "play";
  private lobbyBox: HTMLElement;
  private cta: HTMLElement;
  private chip: HTMLElement;
  private toast: HTMLElement;
  private unsub: () => void;
  private unsubOnline: () => void;
  private unsubInvite: () => void;
  /** Where Play goes: an offline bot match, or online quick play. */
  private server: "offline" | "online" = "offline";
  private ping: number | null = null;
  private pingTimer = 0;
  /** Online action in flight ("quick", "group", "code", "join") and the last error. */
  private busy = "";
  private error = "";
  private code = "";
  private invitedIds = new Set<string>();
  /** The group (a waiting lobby arena) we sit in on Home, until its match starts. */
  private group: Room | null = null;
  private groupUnbind: (() => void)[] = [];
  private groupKey = "";
  private groupVis: "private" | "public" = "private";
  /** Stops the Loadout page's 3D viewer when the page is left. */
  private loadoutDispose: (() => void) | null = null;

  constructor(
    private readonly settings: Settings,
    private readonly input: Input,
    private readonly online: OnlineService,
    private readonly cb: MainMenuCallbacks,
    initial: Section = "play",
  ) {
    this.panel = h("div", { class: "menu-panel" });
    const nav = h("nav", { class: "lobby-tabs", attrs: { "aria-label": "Main menu" } });
    const items: { id: Section; label: string; icon: string }[] = [
      { id: "play", label: "Home", icon: "home" },
      { id: "loadout", label: "Loadout", icon: "gun" },
      { id: "settings", label: "Settings", icon: "gear" },
    ];
    for (const it of items) {
      const b = h("button", { class: "lobby-tab", attrs: { type: "button" }, onclick: () => this.show(it.id) }, icon(it.icon), h("span", null, it.label));
      this.navButtons.set(it.id, b);
      nav.append(b);
    }
    const binds = settings.data.bindings;
    const embers = h("div", { class: "menu-embers", attrs: { "aria-hidden": "true" } });
    for (let i = 0; i < 16; i++) embers.append(h("i", { style: `--x:${(7 + ((i * 37) % 86)).toFixed(0)}%;--d:${(5 + (i % 5) * 1.3).toFixed(1)}s;--t:${(-(i * 0.9)).toFixed(1)}s;--s:${(0.6 + (i % 3) * 0.35).toFixed(2)}` }));
    this.lobbyBox = h("div", { class: "lobby-squad" });
    this.cta = h("div", { class: "lobby-cta" });
    this.toast = h("div", { class: "invite-toasts" });
    const fullscreen = h(
      "button",
      {
        class: "foot-btn",
        attrs: { type: "button", title: "Fullscreen", "aria-label": "Toggle fullscreen" },
        onclick: () => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen?.().catch(() => {})),
      },
      icon("expand"),
    );
    this.el = h(
      "div",
      { class: "screen menu" },
      embers,
      this.toast,
      h(
        "header",
        { class: "lobby-top" },
        h("div", { class: "lobby-brand" }, brandMark(), h("div", null, h("div", { class: "brand" }, "HALOGEN"), h("div", { class: "sub" }, "Arena combat"))),
        nav,
        (this.chip = h("button", { class: "lobby-chip", attrs: { type: "button", title: "Profile & settings" }, onclick: () => this.show("settings") })),
      ),
      h("div", { class: "menu-left" }, this.panel),
      h("aside", { class: "menu-side" }, this.lobbyBox, this.cta),
      h(
        "footer",
        { class: "menu-foot" },
        h("span", { class: "foot-ver" }, `v0.1 · ${BUILD_ID}`),
        h(
          "div",
          { class: "keys" },
          h("span", null, `${bindingLabel(binds.forward)}${bindingLabel(binds.left)}${bindingLabel(binds.back)}${bindingLabel(binds.right)} move`),
          h("span", null, `${bindingLabel(binds.sprint)} slide`),
          h("span", null, `${bindingLabel(binds.crouch)} crouch / slide`),
          h("span", null, "Esc pause"),
        ),
        fullscreen,
      ),
    );
    this.show(initial);
    this.unsub = settings.onChange(() => {
      this.pushGroupSettings();
      this.renderStatus();
      this.renderSide();
    });
    this.unsubOnline = online.onChange(() => {
      if (this.section !== "play") return;
      this.renderSide();
      this.renderStatus();
    });
    this.unsubInvite = online.onInvite((i) => this.showInvite(i));
    this.pingTimer = window.setInterval(() => {
      void this.measurePing();
      // Lost or never reached the server (restart, Wi-Fi drop): keep retrying while Home is open.
      const st = this.online.status;
      if (this.section === "play" && !this.group && (st === "error" || st === "idle")) void this.online.connect(this.settings.data.serverUrl);
    }, 5000);
    // Join the lobby channel in the background: players online and group invites.
    if (online.status !== "online" && online.status !== "connecting") void online.connect(settings.data.serverUrl);
  }

  private joinOptions(pickTeam = false): JoinOptions {
    const o: JoinOptions = { name: this.settings.data.playerName || "Operator", loadout: this.settings.data.loadout };
    if (pickTeam) o.pickTeam = true;
    return o;
  }

  /** One online action at a time (quick play, create group, join): busy labels, errors in the lobby panel. */
  private async run(label: string, fn: () => Promise<Room>, then: (room: Room) => void = (r) => this.cb.onJoinOnline(r)) {
    if (this.busy) return;
    this.busy = label;
    this.error = "";
    this.renderSide();
    this.renderStatus();
    try {
      if (this.online.status !== "online") await this.online.connect(this.settings.data.serverUrl);
      if (this.online.status !== "online") throw new Error(this.online.error || "Can't reach the game server");
      const room = await fn();
      this.busy = "";
      then(room);
    } catch (err) {
      this.busy = "";
      this.error = err instanceof Error ? err.message : String(err);
      this.renderSide();
      this.renderStatus();
    }
  }

  /**
   * Private group: a lobby arena that only invited players (or the code) can join.
   * The host stays in the lobby channel to keep inviting from the group screen.
   */
  private createGroup(inviteId?: string) {
    const d = this.settings.data;
    const m = d.match;
    const name = escapeName(d.playerName || "Operator");
    void this.run("group", async () => {
      const room = await this.online.create(
        {
          ...d.online,
          roomName: `${name} group`,
          mapId: m.mapId,
          mode: m.mode,
          botFill: m.botCount,
          botDifficulty: m.botDifficulty,
          killLimit: m.killLimit,
          timeLimit: m.timeLimit,
          lobby: true,
          private: this.groupVis === "private",
        },
        this.joinOptions(),
        true,
      );
      if (inviteId) this.online.sendInvite(inviteId, room.roomId);
      return room;
    }, (room) => this.enterGroup(room));
  }

  /** Join a group (invite, code or the open-groups list): a waiting lobby stays on Home, a running match opens. */
  private joinGroup(roomId: string) {
    void this.run("join", () => this.online.joinById(roomId, this.joinOptions(true), true), (room) => void this.afterJoin(room));
  }

  private async afterJoin(room: Room) {
    // The first state tells a waiting group apart from a running match.
    const ready = () => !!(room.state as GroupState | undefined)?.phase;
    for (let i = 0; i < 50 && !ready(); i++) await new Promise((r) => setTimeout(r, 40));
    if ((room.state as GroupState).phase === "waiting") this.enterGroup(room);
    else this.cb.onJoinOnline(room);
  }

  private enterGroup(room: Room) {
    this.leaveGroupHandlers();
    this.group = room;
    this.groupKey = "";
    // The menu ignores match traffic until the match starts (NetworkSession takes over then).
    this.groupUnbind = [room.onMessage(Msg.Self, () => {}), room.onMessage(Msg.Event, () => {}), room.onMessage(Msg.Ping, (t: number) => room.send(Msg.Pong, t))];
    const onState = () => {
      if (this.group !== room) return;
      const st = room.state as GroupState;
      if (st.phase === "live") {
        // Host pressed Start: everyone goes into the match together.
        this.leaveGroupHandlers();
        this.group = null;
        this.cb.onJoinOnline(room);
        return;
      }
      this.renderGroupIfChanged();
    };
    room.onStateChange(onState);
    this.groupUnbind.push(() => room.onStateChange.remove(onState));
    room.onLeave(() => {
      if (this.group !== room) return;
      this.leaveGroupHandlers();
      this.group = null;
      this.error = "You left the group";
      this.renderSide();
      this.renderStatus();
    });
    // The host's match options follow the Game modes panel while the group waits.
    this.pushGroupSettings();
    this.renderSide();
    this.renderStatus();
  }

  private leaveGroupHandlers() {
    for (const u of this.groupUnbind) u();
    this.groupUnbind = [];
  }

  private leaveGroup() {
    const g = this.group;
    this.leaveGroupHandlers();
    this.group = null;
    this.error = "";
    if (g) void g.leave(true).catch(() => undefined);
    this.online.setGroup(null);
    this.renderSide();
    this.renderStatus();
  }

  private groupState() {
    const st = (this.group?.state ?? {}) as GroupState;
    const members: GroupMember[] = [];
    st.players?.forEach((p, id) => {
      if (!p.isBot) members.push({ id, name: p.name, color: p.color, ready: !!p.ready });
    });
    const hostId = st.hostId ?? "";
    const others = members.filter((m) => m.id !== hostId);
    return {
      st,
      members,
      hostId,
      isHost: !!this.group && hostId === this.group.sessionId,
      mode: st.mode === "ffa" ? "ffa" : "tdm",
      meReady: !!members.find((m) => m.id === this.group?.sessionId)?.ready,
      readyCount: others.filter((m) => m.ready).length,
      memberCount: others.length,
    };
  }

  /** State patches arrive ~20 times a second: rebuild only when the roster or host changed. */
  private renderGroupIfChanged() {
    const g = this.groupState();
    const st = g.st;
    const key = JSON.stringify([g.hostId, g.mode, g.members.map((m) => [m.id, m.name, m.color, m.ready]), st.mapId, st.botFill, st.botDifficulty, st.killLimit, st.timeLimit]);
    if (key === this.groupKey) return;
    const hostChanged = this.groupKey ? JSON.parse(this.groupKey)[0] !== g.hostId : true;
    this.groupKey = key;
    this.renderSide();
    this.renderStatus();
    // Members see the host's settings (read-only); a host change swaps the left panel too.
    if (this.section === "play" && (!g.isHost || hostChanged)) this.renderLeft();
  }

  /** Host: send the Game modes panel's options to the waiting group. */
  private pushGroupSettings() {
    if (!this.group || !this.groupState().isHost) return;
    const m = this.settings.data.match;
    const p: Partial<LobbySettings> = { mode: m.mode, botFill: m.botCount, botDifficulty: m.botDifficulty, timeLimit: m.timeLimit, killLimit: m.killLimit };
    this.group.send(Msg.LobbySettings, p);
  }

  /** Group view of the lobby panel: code, teams, moves, invites, leave. */
  private renderGroup() {
    const room = this.group!;
    const g = this.groupState();
    const o = this.online;
    const meId = room.sessionId;
    // Public groups appear in the lobby listing; private ones never do.
    const priv = o.subscribed ? !o.rooms.has(room.roomId) : this.groupVis === "private";
    const box = this.lobbyBox;
    const row = (m: GroupMember) => {
      const you = m.id === meId;
      const host = m.id === g.hostId;
      const other = (teamIndex(m.color) === 0 ? 1 : 0) as 0 | 1;
      return h(
        "div",
        { class: `lb-row member${you ? " me" : ""}` },
        h("div", { class: "lb-avatar sm", style: `border-color:${hex(m.color)}` }, h("span", null, m.name.slice(0, 1).toUpperCase())),
        h(
          "div",
          { class: "lb-who" },
          h("b", null, host ? icon("crown", "ic crown") : null, m.name),
          host ? h("small", null, you ? "You · Host" : "Host") : h("small", { class: m.ready ? "rdy on" : "rdy" }, m.ready ? "Ready" : "Not ready"),
        ),
        g.mode === "tdm" && g.isHost
          ? h(
              "button",
              {
                class: "btn small",
                attrs: { type: "button", title: `Move to ${other === 1 ? "Team A" : "Team B"}` },
                onclick: () => (you ? room.send(Msg.Team, { team: other }) : room.send(Msg.AssignTeam, { player: m.id, team: other })),
              },
              `→ ${other === 1 ? "A" : "B"}`,
            )
          : null,
      );
    };
    const lists: HTMLElement[] = [];
    if (g.mode === "tdm") {
      for (const side of [{ team: 1, name: "Team A" }, { team: 0, name: "Team B" }]) {
        const list = g.members.filter((m) => teamIndex(m.color) === side.team);
        lists.push(
          h(
            "div",
            { class: "lb-team", style: `--c:${hex(TEAM_COLORS[side.team])}` },
            h("div", { class: "lb-team-head" }, h("b", null, side.name), h("span", null, String(list.length))),
            ...(list.length ? list.map(row) : [h("div", { class: "lb-team-empty" }, "Empty")]),
          ),
        );
      }
    } else lists.push(h("div", { class: "lb-team ffa" }, h("div", { class: "lb-team-head" }, h("b", null, "Players"), h("span", null, String(g.members.length))), ...g.members.map(row)));

    // Inviting is the host's job (members just see the roster).
    const free = o.subscribed && g.isHost ? o.presence.filter((p) => p.id !== o.selfId && !p.group) : [];
    const invites = free.slice(0, 4).map((p) => {
      const sent = this.invitedIds.has(`${room.roomId}:${p.id}`);
      return h(
        "div",
        { class: "lb-row player" },
        h("div", { class: "lb-avatar sm" }, h("span", null, p.name.slice(0, 1).toUpperCase()), h("i", { class: "online" })),
        h("div", { class: "lb-who" }, h("b", null, p.name), h("small", { class: "muted-s" }, "In menu")),
        h(
          "button",
          {
            class: `btn small${sent ? "" : " primary"}`,
            attrs: { type: "button", disabled: sent },
            onclick: () => {
              if (!o.sendInvite(p.id, room.roomId)) return;
              this.invitedIds.add(`${room.roomId}:${p.id}`);
              this.renderSide();
            },
          },
          sent ? "Invited" : "Invite",
        ),
      );
    });
    const links = inviteLinks(lastServerInfo());
    box.append(
      h("div", { class: "lb-head" }, h("h3", null, "Your group"), h("span", { class: `lb-vis${priv ? "" : " pub"}` }, priv ? "Private" : "Public")),
      h("div", { class: "lb-codeline" }, h("span", null, "Code"), copyRow(room.roomId, "Group code", "lb-code-copy")),
      h("div", { class: `lb-teams${g.mode === "ffa" ? " ffa" : ""}` }, ...lists),
      h("div", { class: "lb-invites" }, g.isHost ? h("div", { class: "lb-sub" }, h("span", null, "Invite players"), links.lan ? h("small", { attrs: { title: displayUrl(links.lan) } }, "Same Wi-Fi: " + displayUrl(links.lan).replace(/^https?:\/\//, "")) : null) : null, g.isHost ? h("div", { class: "lb-list" }, ...(invites.length ? invites : [h("div", { class: "lb-row empty static" }, h("span", { class: "lb-plus" }, icon("plus")), h("span", { class: "lb-invite" }, o.subscribed ? "Nobody else online · share the code" : "Share the code"))])) : null),
      h("div", { class: "lb-actions" }, h("button", { class: "btn danger lb-leave", attrs: { type: "button" }, onclick: () => this.leaveGroup() }, "Leave group"), this.error ? h("div", { class: "lb-error" }, this.error) : null),
    );
  }

  /** "X invited you to their private group": Join / Decline, dismissed after 30 s. */
  private showInvite(i: GroupInvite) {
    const card = h(
      "div",
      { class: "invite-toast" },
      h("div", { class: "it-txt" }, h("b", null, i.fromName), h("span", null, " invited you to their private group")),
      h(
        "div",
        { class: "it-actions" },
        h(
          "button",
          {
            class: "btn small primary",
            attrs: { type: "button" },
            onclick: () => {
              card.remove();
              this.joinGroup(i.roomId);
            },
          },
          "Join",
        ),
        h("button", { class: "btn small", attrs: { type: "button" }, onclick: () => card.remove() }, "Decline"),
      ),
    );
    this.toast.append(card);
    while (this.toast.children.length > 3) this.toast.firstElementChild?.remove();
    setTimeout(() => card.remove(), 30000);
  }

  private goOnline() {
    this.server = "online";
    if (this.online.status !== "online" && this.online.status !== "connecting") void this.online.connect(this.settings.data.serverUrl);
    void this.measurePing();
    this.renderStatus();
    this.renderSide();
  }

  // ── Right column: squad lobby ─────────────────────────────────────

  private renderSide() {
    if (this.group) {
      clear(this.lobbyBox);
      this.renderGroup();
      return;
    }
    const d = this.settings.data;
    const c = loadCareer();
    const lv = levelOf(c.xp);
    const kd = c.deaths > 0 ? (c.kills / c.deaths).toFixed(2) : c.kills.toFixed(2);
    const name = d.playerName || "Operator";
    const o = this.online;
    const connected = o.status === "online" && o.subscribed;
    const others = connected ? o.presence.filter((p) => p.id !== o.selfId) : [];
    const free = others.filter((p) => !p.group);
    // Keep a half-typed group code (and its focus) across rebuilds.
    const prev = this.lobbyBox.querySelector<HTMLInputElement>(".lb-code input");
    if (prev) this.code = prev.value;
    const refocus = !!prev && document.activeElement === prev;
    clear(this.lobbyBox);

    const head = h(
      "div",
      { class: "lb-head" },
      h("h3", null, "Lobby"),
      h("span", { class: `lb-count${connected ? " on" : ""}` }, icon("users"), connected ? `${others.length + 1} online` : o.status === "connecting" ? "Connecting…" : "Offline"),
    );
    const me = h(
      "div",
      { class: "lb-row me" },
      h("div", { class: "lb-avatar" }, h("span", null, name.slice(0, 1).toUpperCase()), h("i", { class: connected ? "online" : "online off" })),
      h("div", { class: "lb-who" }, h("b", null, icon("crown", "ic crown"), name), h("small", null, "Host")),
      h("span", { class: "lb-level", attrs: { title: lv.rank } }, `LV ${lv.level}`),
    );

    const rows: HTMLElement[] = [];
    if (connected) {
      for (const p of free.slice(0, 5)) {
        const sent = this.invitedIds.has(p.id);
        rows.push(
          h(
            "div",
            { class: "lb-row player" },
            h("div", { class: "lb-avatar sm" }, h("span", null, p.name.slice(0, 1).toUpperCase()), h("i", { class: "online" })),
            h("div", { class: "lb-who" }, h("b", null, p.name), h("small", { class: "muted-s" }, "In menu")),
            h(
              "button",
              {
                class: `btn small${sent ? "" : " primary"}`,
                attrs: { type: "button", disabled: sent || !!this.busy, title: "Create a private group and invite them" },
                onclick: () => {
                  this.invitedIds.add(p.id);
                  this.createGroup(p.id);
                },
              },
              sent ? "Invited" : "Invite",
            ),
          ),
        );
      }
      // Friends already in a group: public groups are listed, so they can be joined directly;
      // a private group needs its host's invite (or the code).
      for (const p of others.filter((x) => x.group).slice(0, 3)) {
        const listed = !!p.group && o.rooms.has(p.group);
        rows.push(
          h(
            "div",
            { class: `lb-row player${listed ? "" : " busy"}` },
            h("div", { class: "lb-avatar sm" }, h("span", null, p.name.slice(0, 1).toUpperCase()), h("i", { class: "online" })),
            h("div", { class: "lb-who" }, h("b", null, p.name), h("small", { class: "muted-s" }, listed ? "In a public group" : "In a private group")),
            listed
              ? h("button", { class: "btn small primary", attrs: { type: "button", disabled: !!this.busy }, onclick: () => this.joinGroup(p.group!) }, "Join")
              : h("span", { class: "lb-tag" }, "Private"),
          ),
        );
      }
      // Players already in a running match (they leave the menu channel while playing): from the
      // arena listing's member names, with a Join that lands on that match's team pick.
      let inMatch = 0;
      for (const r of o.rooms.values()) {
        if (r.meta?.phase !== "live" || r.locked || r.clients >= r.maxClients) continue;
        for (const m of r.meta.members ?? []) {
          if (inMatch >= 4) break;
          inMatch++;
          rows.push(
            h(
              "div",
              { class: "lb-row player" },
              h("div", { class: "lb-avatar sm", style: `border-color:${hex(m.color)}` }, h("span", null, m.name.slice(0, 1).toUpperCase())),
              h("div", { class: "lb-who" }, h("b", null, m.name), h("small", { class: "muted-s" }, `In match · ${MAPS[r.meta.mapId]?.name ?? "Arena"} · ${r.clients}/${r.maxClients}`)),
              h("button", { class: "btn small primary", attrs: { type: "button", disabled: !!this.busy, title: "Join their match" }, onclick: () => this.joinGroup(r.roomId) }, "Join"),
            ),
          );
        }
      }
      if (!rows.length) rows.push(h("div", { class: "lb-row empty static" }, h("span", { class: "lb-plus" }, icon("plus")), h("span", { class: "lb-invite" }, "Nobody else online yet")));
    } else {
      for (let i = 0; i < 3; i++) {
        rows.push(
          h(
            "button",
            { class: "lb-row empty", attrs: { type: "button" }, onclick: () => this.goOnline() },
            h("span", { class: "lb-plus" }, icon("plus")),
            i === 1 ? h("span", { class: "lb-invite" }, o.status === "connecting" ? "Connecting…" : "Go online to invite friends") : null,
          ),
        );
      }
    }

    const input = h("input", { class: "text-input", attrs: { type: "text", placeholder: "Group code", value: this.code, spellcheck: "false", "aria-label": "Group code" } });
    const join = () => {
      const id = input.value.trim();
      if (id) this.joinGroup(id);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") join();
    });
    const vis = h(
      "div",
      { class: "lb-vis-pick", attrs: { role: "radiogroup", "aria-label": "Group visibility" } },
      ...(["private", "public"] as const).map((v) =>
        h(
          "button",
          {
            class: this.groupVis === v ? "on" : "",
            attrs: { type: "button", role: "radio", "aria-checked": this.groupVis === v, title: v === "private" ? "Only invited players or the code" : "Listed for everyone online" },
            onclick: () => {
              this.groupVis = v;
              this.renderSide();
            },
          },
          v === "private" ? "Private" : "Public",
        ),
      ),
    );
    // Public groups waiting for players (private ones are never listed).
    const open = connected ? [...o.rooms.values()].filter((r) => r.meta?.phase === "waiting" && !r.locked && r.clients < r.maxClients).slice(0, 3) : [];
    const openRows = open.map((r) =>
      h(
        "div",
        { class: "lb-row player" },
        h("div", { class: "lb-avatar sm" }, h("span", null, (r.meta?.hostName || r.meta?.roomName || "G").slice(0, 1).toUpperCase())),
        h("div", { class: "lb-who" }, h("b", null, r.meta?.roomName || "Group"), h("small", { class: "muted-s" }, `${r.clients}/${r.maxClients} · ${MAPS[r.meta?.mapId ?? ""]?.name ?? "Arena"}`)),
        h("button", { class: "btn small primary", attrs: { type: "button", disabled: !!this.busy }, onclick: () => this.joinGroup(r.roomId) }, "Join"),
      ),
    );
    const actions = h(
      "div",
      { class: "lb-actions" },
      openRows.length ? h("div", { class: "lb-sub" }, h("span", null, "Open groups")) : null,
      ...openRows,
      h(
        "div",
        { class: "lb-create" },
        vis,
        h(
          "button",
          { class: "btn lb-group", attrs: { type: "button", disabled: !!this.busy }, onclick: () => this.createGroup() },
          icon("users"),
          h("span", null, this.busy === "group" ? "Creating…" : "Create group"),
        ),
      ),
      h("div", { class: "lb-code" }, input, h("button", { class: "btn small", attrs: { type: "button", disabled: !!this.busy }, onclick: join }, this.busy === "code" || this.busy === "join" ? "Joining…" : "Join")),
      this.error ? h("div", { class: "lb-error" }, this.error) : null,
    );
    this.lobbyBox.append(head, me, h("div", { class: "lb-list" }, ...rows), actions, h("div", { class: "lb-foot" }, h("span", null, lv.rank), h("span", null, `K/D ${kd}`), h("span", null, `${c.wins} wins`)));
    if (refocus) input.focus();
  }

  // ── Profile chip and the Play block ───────────────────────────────

  private renderStatus() {
    const d = this.settings.data;
    const m = d.match;
    const map = MAPS[m.mapId];
    const name = d.playerName || "Operator";
    const lv = levelOf(loadCareer().xp);
    clear(this.chip);
    this.chip.append(
      h("span", { class: "chip-avatar" }, h("span", null, name.slice(0, 1).toUpperCase()), h("i", { class: "online" })),
      h("div", { class: "chip-id" }, h("b", null, name), h("small", null, `LV ${lv.level} · ${m.mode === "tdm" ? TEAM_NAMES[0] : "Free-for-all"}`)),
      icon("down", "ic caret"),
    );
    clear(this.cta);
    if (this.group) {
      const g = this.groupState();
      const room = this.group;
      this.cta.append(
        h("div", { class: "server-bar" }, h("span", { class: "server-pick static" }, icon("users"), h("span", null, `Group · ${g.members.length} player${g.members.length === 1 ? "" : "s"}`)), h("span", { class: "server-ping" }, "Online")),
        g.isHost
          ? g.readyCount < g.memberCount
            ? h("button", { class: "btn play-big waiting", attrs: { type: "button", disabled: true } }, h("span", { class: "spinner" }), h("span", null, `Ready ${g.readyCount} / ${g.memberCount}`))
            : h(
                "button",
                {
                  class: "btn play-big",
                  attrs: { type: "button" },
                  onclick: (e: Event) => {
                    const b = e.currentTarget as HTMLButtonElement;
                    b.disabled = true;
                    b.lastElementChild!.textContent = "Starting…";
                    this.pushGroupSettings();
                    room.send(Msg.Start);
                  },
                },
                icon("play", "ic play"),
                h("span", null, "Start match"),
              )
          : h(
              "button",
              {
                class: `btn play-big${g.meReady ? " is-ready" : ""}`,
                attrs: { type: "button" },
                onclick: () => room.send(Msg.Ready, { ready: !g.meReady }),
              },
              h("span", null, g.meReady ? "Ready ✓" : "Ready up"),
            ),
        h(
          "div",
          { class: "cta-line" },
          g.isHost
            ? g.memberCount === 0
              ? "Invite players, or start with bots only"
              : `${g.readyCount} of ${g.memberCount} member${g.memberCount === 1 ? "" : "s"} ready`
            : g.meReady
              ? "You're ready · press again to cancel · the host starts the match"
              : "Press Ready up when you're set",
        ),
      );
      return;
    }
    const online = this.server === "online";
    const bars = this.ping === null ? 0 : this.ping < 60 ? 4 : this.ping < 120 ? 3 : this.ping < 200 ? 2 : 1;
    this.cta.append(
      h(
        "div",
        { class: "server-bar" },
        h(
          "button",
          {
            class: "server-pick",
            attrs: { type: "button", title: "Switch between offline bots and online play" },
            onclick: () => {
              if (online) {
                this.server = "offline";
                this.renderStatus();
              } else this.goOnline();
            },
          },
          icon("globe"),
          h("span", null, `Server: ${online ? "Online" : "Offline · bots"}`),
          icon("down", "ic caret"),
        ),
        h(
          "span",
          { class: `server-ping${online ? "" : " off"}` },
          h("span", { class: `bars b${online ? bars : 4}` }, h("i"), h("i"), h("i"), h("i")),
          online ? (this.ping === null ? "…" : `${this.ping}ms`) : "Local",
        ),
      ),
      h(
        "button",
        {
          class: "btn play-big",
          attrs: { type: "button", disabled: !!this.busy },
          // Offline: the app asks for the weapon over the arena. Online: ask now, the loadout is sent when joining.
          onclick: async () => {
            if (!online) return this.cb.onDeploy({ ...this.settings.data.match }, name);
            if (!(await selectWeapon(this.el, this.settings))) return;
            void this.run("quick", () => this.online.quickPlay(this.joinOptions()));
          },
        },
        icon("play", "ic play"),
        h("span", null, this.busy === "quick" ? "Searching…" : online ? "Quick play" : "Play"),
      ),
      h("div", { class: "cta-line" }, `${m.mode === "tdm" ? "Team deathmatch" : "Free-for-all"} · ${map?.name ?? m.mapId} · ${online ? "online" : `${m.botCount} bots`} · first to ${m.killLimit}`),
    );
  }

  /** Round trip to the game server's info endpoint (what an online match would see, roughly). */
  private async measurePing() {
    if (this.server !== "online") return;
    const ws = normalizeServerUrl(this.settings.data.serverUrl) || defaultServerUrl();
    const url = `${ws.replace(/^ws/i, "http")}/__halogen/info`;
    const t0 = performance.now();
    try {
      const r = await fetch(url, { cache: "no-store" });
      this.ping = r.ok ? Math.round(performance.now() - t0) : null;
    } catch {
      this.ping = null;
    }
    if (this.section === "play") this.renderStatus();
  }

  show(s: Section) {
    if (s === "online") {
      // The Online tab is gone: Home handles quick play, private groups and invites.
      s = "play";
      this.goOnline();
    }
    this.loadoutDispose?.();
    this.loadoutDispose = null;
    this.section = s;
    for (const [id, b] of this.navButtons) b.classList.toggle("active", id === s);
    // Settings and Loadout take the whole screen.
    this.el?.classList.toggle("wide", s === "settings" || s === "loadout");
    this.el?.classList.toggle("loadout", s === "loadout");
    this.el?.classList.toggle("no-side", s !== "play");
    clear(this.panel);
    this.panel.style.animation = "none";
    void this.panel.offsetWidth;
    this.panel.style.animation = "";
    if (s === "play") {
      this.renderLeft();
      this.renderSide();
      this.renderStatus();
    } else if (s === "loadout") {
      const page = loadoutPage(this.settings);
      this.loadoutDispose = page.dispose;
      this.panel.append(page.el);
    }
    else this.panel.append(new SettingsPanel(this.settings, this.input).el);
  }

  // ── Left column: game modes, match options, featured map ──────────

  /** Host / solo: the editable Game modes panel. Group member: the host's settings, read-only. */
  private renderLeft() {
    clear(this.panel);
    const g = this.group ? this.groupState() : null;
    this.panel.append(g && !g.isHost ? this.memberPanel(g.st) : this.playPanel());
  }

  private memberPanel(st: GroupState) {
    const map = MAPS[st.mapId ?? ""];
    const row = (k: string, v: string) => h("div", { class: "ms-row" }, h("span", null, k), h("b", null, v));
    const bots = st.botFill ?? 0;
    const time = st.timeLimit ?? 0;
    return h(
      "div",
      { class: "play-col" },
      h(
        "section",
        { class: "lp-card modes" },
        h("h3", { class: "lp-title" }, "Match settings · set by host"),
        h(
          "div",
          { class: "ms-list" },
          row("Mode", st.mode === "ffa" ? "Free For All" : "Team Deathmatch"),
          row("Map", map?.name ?? "—"),
          row("Bots", bots > 0 ? `${bots} · ${DIFF_NAME[st.botDifficulty ?? ""] ?? ""}` : "Off"),
          row("Kill limit", String(st.killLimit ?? "—")),
          row("Time limit", time > 0 ? `${Math.round(time / 60)} min` : "None"),
        ),
        h("p", { class: "ms-hint" }, "Only the host can change these. Press Ready up when you're set."),
      ),
      map
        ? h(
            "section",
            { class: "map-feature" },
            h("img", { class: "mf-shot", attrs: { src: `${import.meta.env.BASE_URL}maps/${map.id}.jpg`, alt: `${map.name} preview` }, onerror: (e: Event) => ((e.target as HTMLImageElement).src = mapPlan(map)) }),
            h("span", { class: "mf-tag" }, "Map"),
            h("div", { class: "mf-info" }, h("b", null, map.name), h("small", null, map.tagline)),
          )
        : null,
    );
  }

  private playPanel() {
    const m = this.settings.data.match;
    const setMatch = (mut: (x: MatchSettings) => void) => this.settings.update((x) => mut(x.match));
    const rows = MODES.map((md) => {
      const b = h(
        "button",
        {
          class: `mode-row${md.id === m.mode ? " on" : ""}`,
          attrs: { type: "button", "aria-pressed": String(md.id === m.mode) },
          onclick: () => {
            setMatch((x) => (x.mode = md.id));
            for (const r of rows) r.classList.toggle("on", r === b);
          },
        },
        icon(md.icon, "ic mode-ic"),
        h("div", { class: "mode-txt" }, h("b", null, md.name), h("small", null, md.sub)),
        icon("chevron", "ic mode-go"),
      );
      return b;
    });
    const options = h(
      "div",
      { class: "mode-options" },
      slider({ label: "Bots", min: 0, max: MAX_PLAYERS - 1, step: 1, value: m.botCount, format: (v) => (v === 0 ? "Off" : String(v)), onInput: (v) => setMatch((x) => (x.botCount = v)) }),
      field(
        "Bot difficulty",
        segmented<BotDifficulty>({
          full: true,
          options: [
            { value: "easy", label: "Recruit" },
            { value: "normal", label: "Veteran" },
            { value: "hard", label: "Elite" },
          ],
          value: m.botDifficulty,
          onChange: (v) => setMatch((x) => (x.botDifficulty = v)),
        }),
      ),
      field(
        "Time limit",
        segmented<number>({
          full: true,
          options: [
            { value: 300, label: "5m" },
            { value: 480, label: "8m" },
            { value: 720, label: "12m" },
            { value: 0, label: "None" },
          ],
          value: [300, 480, 720, 0].includes(m.timeLimit) ? m.timeLimit : 480,
          onChange: (v) => setMatch((x) => (x.timeLimit = v)),
        }),
      ),
    );
    return h("div", { class: "play-col" }, h("section", { class: "lp-card modes" }, h("h3", { class: "lp-title" }, "Game modes"), h("div", { class: "mode-list" }, ...rows), options), this.mapCard());
  }

  /**
   * Selected map as a large card. The arrows only change the selection: the match
   * loads its map when it starts, so browsing maps never shows a loading screen.
   */
  private mapCard() {
    const ids = Object.keys(MAPS);
    const card = h("section", { class: "map-feature" });
    const paint = () => {
      const inGroup = !!this.group;
      const id = inGroup ? (this.groupState().st.mapId ?? this.settings.data.match.mapId) : this.settings.data.match.mapId;
      const mp = MAPS[id] ?? MAPS[ids[0]];
      const i = Math.max(0, ids.indexOf(mp.id));
      const step = (d: number) => {
        const next = ids[(i + d + ids.length) % ids.length];
        this.settings.update((x) => (x.match.mapId = next));
        paint();
      };
      clear(card);
      card.append(
        h("img", {
          class: "mf-shot",
          attrs: { src: `${import.meta.env.BASE_URL}maps/${mp.id}.jpg`, alt: `${mp.name} preview` },
          onerror: (e: Event) => ((e.target as HTMLImageElement).src = mapPlan(mp)),
        }),
        h("span", { class: "mf-tag" }, "Map"),
        h("span", { class: "mf-count" }, `${i + 1} / ${ids.length}`),
        h("div", { class: "mf-info" }, h("b", null, mp.name), h("small", null, mp.tagline)),
        inGroup ? h("span", { class: "mf-fixed" }, "Set by group") : h("button", { class: "mf-nav prev", attrs: { type: "button", "aria-label": "Previous map" }, onclick: () => step(-1) }, icon("chevronLeft")),
        inGroup ? h("span") : h("button", { class: "mf-nav next", attrs: { type: "button", "aria-label": "Next map" }, onclick: () => step(1) }, icon("chevron")),
      );
    };
    paint();
    return card;
  }

  get current() {
    return this.section;
  }

  dispose() {
    this.leaveGroupHandlers();
    this.unsub();
    this.unsubOnline();
    this.unsubInvite();
    clearInterval(this.pingTimer);
    this.loadoutDispose?.();
    this.el.remove();
  }
}
