import type { Room } from "@colyseus/sdk";
import { botsToFill, DEFAULT_RULE_INDEX, decodeRules, encodeRules, MAPS, Msg, ROOM_LIMITS, teamIndex, type GroupInvite, type JoinOptions, type LobbySettings, type MatchMode, type MatchSettings, isMode, MODE_LIST } from "@halogen/shared";
import type { Input } from "../core/Input";
import { defaultServerUrl, lastServerInfo, normalizeServerUrl, type OnlineService } from "../net/OnlineService";
import type { Settings } from "../core/Settings";
import { levelOf, loadCareer } from "../core/Career";
import { account } from "../net/Account";
import { accountChip } from "./AccountChip";
import { clear, escapeName, h, hex } from "./dom";
import { copyText, displayUrl, inviteLinks } from "./share";
import { privateLobby } from "./PrivateLobby";
import { brandMark, icon } from "./Icons";
import { selectWeapon } from "./WeaponSelect";
import { loadoutPage } from "./LoadoutPage";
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
  killLimit?: number;
  timeLimit?: number;
  botsOff?: boolean;
  rules?: string;
  players?: { forEach(cb: (p: { name: string; color: number; isBot: boolean; ready?: boolean }, id: string) => void): void };
}
interface GroupMember {
  id: string;
  name: string;
  color: number;
  ready: boolean;
}

/** Public matches use any map: picked when the match starts. */
const randomMap = () => {
  const ids = Object.keys(MAPS);
  return ids[Math.floor(Math.random() * ids.length)];
};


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
  private toast: HTMLElement;
  private chip = accountChip();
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
  private invitedIds = new Set<string>();
  /** The group (a waiting lobby arena) we sit in on Home, until its match starts. */
  private group: Room | null = null;
  private groupUnbind: (() => void)[] = [];
  private groupKey = "";
  private groupScreen: HTMLElement | null = null;
  /** A group code from the page link (?group=…), joined once the server is reached. */
  private pendingGroup = "";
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
    const embers = h("div", { class: "menu-embers", attrs: { "aria-hidden": "true" } });
    for (let i = 0; i < 16; i++) embers.append(h("i", { style: `--x:${(7 + ((i * 37) % 86)).toFixed(0)}%;--d:${(5 + (i % 5) * 1.3).toFixed(1)}s;--t:${(-(i * 0.9)).toFixed(1)}s;--s:${(0.6 + (i % 3) * 0.35).toFixed(2)}` }));
    this.lobbyBox = h("div", { class: "lobby-squad" });
    this.cta = h("div", { class: "lobby-cta" });
    this.toast = h("div", { class: "invite-toasts" });
    this.el = h(
      "div",
      { class: "screen menu" },
      embers,
      this.toast,
      h(
        "header",
        { class: "lobby-top" },
        h("div", { class: "lobby-brand" }, brandMark(), h("div", null, h("div", { class: "brand" }, "HALOGEN"), h("div", { class: "sub" }, "Arena combat"))),
        h("div", { class: "lobby-right" }, this.chip.el, nav),
      ),
      h("div", { class: "menu-left" }, this.panel),
      h("aside", { class: "menu-side" }, this.cta),
    );
    this.show(initial);
    this.unsub = settings.onChange(() => {
      this.pushGroupSettings();
      this.renderStatus();
      this.renderSide();
    });
    // A friend's link (?group=code): join that group once the server is reached.
    const wanted = new URLSearchParams(location.search).get("group");
    if (wanted) {
      this.pendingGroup = wanted.slice(0, 64);
      history.replaceState(null, "", location.pathname);
      this.goOnline();
    }
    this.unsubOnline = online.onChange(() => {
      if (this.pendingGroup && online.status === "online" && !this.busy && !this.group) {
        const id = this.pendingGroup;
        this.pendingGroup = "";
        this.joinGroup(id);
      }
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
    // Lets the server add this match to the player's career.
    if (account.token) o.token = account.token;
    if (pickTeam) o.pickTeam = true;
    return o;
  }

  /** One online action at a time (quick play, private group, join): busy labels, errors in the lobby panel. */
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
    if (this.busy) return;
    const d = this.settings.data;
    const m = d.match;
    const name = escapeName(d.playerName || "Operator");
    void this.run("group", async () => {
      const room = await this.online.create(
        {
          ...d.online,
          maxHumans: ROOM_LIMITS.maxHumans,
          roomName: `${name} group`,
          mapId: m.mapId,
          mode: m.mode,
          killLimit: m.killLimit,
          timeLimit: m.timeLimit,
          lobby: true,
          private: true,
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

  /** Back from a match: sit in the same group's private lobby again. */
  resumeGroup(room: Room) {
    this.enterGroup(room);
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
      mode: (isMode(st.mode) ? st.mode : "tdm") as MatchMode,
      meReady: !!members.find((m) => m.id === this.group?.sessionId)?.ready,
      readyCount: others.filter((m) => m.ready).length,
      memberCount: others.length,
    };
  }

  /** State patches arrive ~20 times a second: rebuild only when the roster or host changed. */
  private renderGroupIfChanged() {
    const g = this.groupState();
    const st = g.st;
    const key = JSON.stringify([g.hostId, g.mode, g.members.map((m) => [m.id, m.name, m.color, m.ready]), st.mapId, st.killLimit, st.timeLimit, !!st.botsOff, st.rules ?? ""]);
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
    const p: Partial<LobbySettings> = { mode: m.mode, mapId: m.mapId, timeLimit: m.timeLimit, killLimit: m.killLimit };
    this.group.send(Msg.LobbySettings, p);
  }

  /** Public (the open lobby) / Private (your own group with its two teams). */
  private visibilityPick(): HTMLElement {
    const priv = !!this.group;
    const option = (label: string, on: boolean, title: string, pick: () => void) =>
      h("button", { class: on ? "on" : "", attrs: { type: "button", role: "radio", "aria-checked": on, title, disabled: !!this.busy }, onclick: () => (on ? undefined : pick()) }, label);
    return h(
      "div",
      { class: "lb-vis-pick", attrs: { role: "radiogroup", "aria-label": "Lobby visibility" } },
      option(this.busy === "group" ? "Opening…" : "Private", priv, "Your own group: pick teams, invite players or share the code", () => this.createGroup()),
      option("Public", !priv, priv ? "Leave the group" : "The open lobby", () => this.leaveGroup()),
    );
  }

  /** The private lobby screen (replaces Home while a group waits). */
  private renderGroupScreen() {
    const showing = !!this.group && this.section === "play";
    this.el.classList.toggle("in-group", showing);
    // Keep a half-typed group code (and its focus) across rebuilds.
    const typed = this.groupScreen?.querySelector<HTMLInputElement>(".pl-code");
    const code = typed?.value ?? "";
    const refocus = !!typed && document.activeElement === typed;
    this.groupScreen?.remove();
    this.groupScreen = null;
    if (!showing) return;
    const room = this.group!;
    const g = this.groupState();
    const o = this.online;
    const m = this.settings.data.match;
    const links = inviteLinks(lastServerInfo());
    const base = displayUrl(links.pub ?? links.lan ?? location.origin);
    const setMatch = (mut: (x: MatchSettings) => void) => this.settings.update((x) => mut(x.match));
    const me = g.members.find((x) => x.id === room.sessionId);
    this.groupScreen = privateLobby(
      {
        meId: room.sessionId,
        isHost: g.isHost,
        hostId: g.hostId,
        members: g.members,
        mode: g.mode,
        noBots: !!g.st.botsOff,
        rules: decodeRules(g.st.rules),
        gun: this.settings.data.loadout.weapon,
        gunFinish: this.settings.data.gunFinish,
        mapId: g.st.mapId ?? m.mapId,
        timeLimit: g.st.timeLimit ?? m.timeLimit,
        link: `${base}/?group=${room.roomId}`,
        meReady: g.meReady,
        readyCount: g.readyCount,
        memberCount: g.memberCount,
        modes: MODE_LIST.map((x) => ({ id: x.id, label: x.short })),
        invitable: o.subscribed && g.isHost ? o.presence.filter((p) => p.id !== o.selfId && !p.group).map((p) => ({ id: p.id, name: p.name, sent: this.invitedIds.has(`${room.roomId}:${p.id}`) })) : [],
        busy: !!this.busy,
        error: this.error,
      },
      {
        setReady: (ready) => {
          if (ready) this.fullscreen();
          room.send(Msg.Ready, { ready });
        },
        start: () => {
          this.fullscreen();
          this.pushGroupSettings();
          room.send(Msg.Start);
        },
        switchTeam: () => room.send(Msg.Team, { team: me && teamIndex(me.color) === 1 ? 0 : 1 }),
        pickMap: (id) => setMatch((x) => (x.mapId = id)),
        pickMode: (mode) => setMatch((x) => (x.mode = mode)),
        pickTime: (seconds) => setMatch((x) => (x.timeLimit = seconds)),
        pickGun: (id) => this.settings.update((x) => (x.loadout = { weapon: id })),
        pickRule: (rule, option) => {
          const next = decodeRules(g.st.rules);
          next[rule] = option;
          room.send(Msg.LobbySettings, { rules: encodeRules(next) });
        },
        resetRules: () => room.send(Msg.LobbySettings, { rules: encodeRules(DEFAULT_RULE_INDEX) }),
        pickBots: (off) => room.send(Msg.LobbySettings, { botFill: off ? 0 : -1 }),
        invite: (id) => {
          if (!o.sendInvite(id, room.roomId)) return;
          this.invitedIds.add(`${room.roomId}:${id}`);
          this.renderGroupScreen();
        },
        joinCode: (code) => {
          this.leaveGroup();
          this.joinGroup(code);
        },
        goPublic: () => this.leaveGroup(),
        leave: () => this.leaveGroup(),
      },
    );
    this.el.append(this.groupScreen);
    const field = this.groupScreen.querySelector<HTMLInputElement>(".pl-code");
    if (field && code) field.value = code;
    if (field && refocus) field.focus();
  }

  /** "X invited you to their private group": Join / Decline, dismissed after 30 s. */
  private showInvite(i: GroupInvite) {
    const toast = h("div", { class: "invite-toast" });
    const timer = window.setTimeout(() => toast.remove(), 30000);
    const close = () => {
      clearTimeout(timer);
      toast.remove();
    };
    toast.append(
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
              close();
              this.joinGroup(i.roomId);
            },
          },
          "Join",
        ),
        h("button", { class: "btn small", attrs: { type: "button" }, onclick: close }, "Decline"),
      ),
    );
    this.toast.append(toast);
  }

  /** Starting a game goes full screen (browsers only allow it from a click, so this runs inside the click). */
  private fullscreen() {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  /** Switch Home to the online server (quick play, groups, invites). */
  private goOnline() {
    this.server = "online";
    this.ping = null;
    if (this.online.status !== "online" && this.online.status !== "connecting") void this.online.connect(this.settings.data.serverUrl);
    void this.measurePing();
    this.renderStatus();
    this.renderSide();
  }

  private renderSide() {
    this.renderGroupScreen();
    if (this.group) return;
    const d = this.settings.data;
    const c = loadCareer();
    const lv = levelOf(c.xp);
    const kd = c.deaths > 0 ? (c.kills / c.deaths).toFixed(2) : c.kills.toFixed(2);
    const name = d.playerName || "Operator";
    const o = this.online;
    const connected = o.status === "online" && o.subscribed;
    const others = connected ? o.presence.filter((p) => p.id !== o.selfId) : [];
    const free = others.filter((p) => !p.group);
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
      // Friends already in a group need its host's invite (or the code).
      for (const p of others.filter((x) => x.group).slice(0, 3)) {
        rows.push(
          h(
            "div",
            { class: "lb-row player busy" },
            h("div", { class: "lb-avatar sm" }, h("span", null, p.name.slice(0, 1).toUpperCase()), h("i", { class: "online" })),
            h("div", { class: "lb-who" }, h("b", null, p.name), h("small", { class: "muted-s" }, "In a private group")),
            h("span", { class: "lb-tag" }, "Private"),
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
      if (!rows.length) {
        rows.push(h("div", { class: "lb-row empty static" }, h("span", { class: "lb-plus" }, icon("plus")), h("span", { class: "lb-invite" }, "Nobody else online yet")));
        // Friends who open the link show up here (once their game has loaded), or join a private group by its link.
        const share = h("button", { class: "lb-row empty", attrs: { type: "button", title: "Send this link to a friend: they appear in your lobby when it opens" } }, h("span", { class: "lb-plus" }, icon("plus")), h("span", { class: "lb-invite" }, "Copy game link"));
        share.addEventListener("click", async () => {
          const ok = await copyText(location.origin + location.pathname);
          const label = share.querySelector(".lb-invite")!;
          label.textContent = ok ? "Link copied: send it to a friend" : "Copy failed";
        });
        rows.push(share);
      }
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

    const actions = this.error ? h("div", { class: "lb-actions" }, h("div", { class: "lb-error" }, this.error)) : null;
    this.lobbyBox.append(head, me, h("div", { class: "lb-list" }, ...rows), ...(actions ? [actions] : []));
  }

  // ── The Play block ────────────────────────────────────────────────

  private renderStatus() {
    const d = this.settings.data;
    const m = d.match;
    const name = d.playerName || "Operator";
    clear(this.cta);
    if (this.group) return;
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
      this.visibilityPick(),
      h(
        "button",
        {
          class: "btn play-big",
          attrs: { type: "button", disabled: !!this.busy },
          // Offline: the app asks for the weapon over the arena. Online: ask now, the loadout is sent when joining.
          onclick: async () => {
            this.fullscreen();
            if (!online) return this.cb.onDeploy({ ...this.settings.data.match, mode: "ffa", mapId: randomMap(), botCount: botsToFill("ffa", 1) }, name);
            if (!(await selectWeapon(this.el, this.settings))) return;
            void this.run("quick", () => this.online.quickPlay(this.joinOptions()));
          },
        },
        icon("play", "ic play"),
        h("span", null, this.busy === "quick" ? "Searching…" : online ? "Quick play" : "Play"),
      ),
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
    this.renderGroupScreen();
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

  /** The Game modes panel and the featured map. */
  private renderLeft() {
    clear(this.panel);
    this.panel.append(this.profilePanel());
  }

  /** Home's left column: who you are (rank, level, stats) and the gun you carry. */
  private profilePanel() {
    const d = this.settings.data;
    const c = loadCareer();
    const lv = levelOf(c.xp);
    const kd = c.deaths > 0 ? (c.kills / c.deaths).toFixed(2) : c.kills.toFixed(2);
    const acc = c.shotsFired > 0 ? `${Math.round((c.shotsHit / c.shotsFired) * 100)}%` : "—";
    const name = d.playerName || "Operator";
    const stat = (v: string, k: string) => h("div", { class: "pf-stat" }, h("b", null, v), h("span", null, k));
    return h(
      "div",
      { class: "play-col" },
      h(
        "section",
        { class: "pf-card" },
        h("h3", { class: "pf-title" }, "Operator"),
        h(
          "div",
          { class: "pf-id" },
          h("div", { class: "pf-avatar" }, name.slice(0, 1).toUpperCase()),
          h("div", null, h("b", null, name), h("small", null, `${lv.rank} · LV ${lv.level}`)),
        ),
        h("div", { class: "pf-xp", attrs: { title: `${lv.into} / ${lv.need} XP` } }, h("i", { style: `width:${Math.round(lv.progress * 100)}%` })),
        h("div", { class: "pf-stats" }, stat(kd, "K/D"), stat(String(c.kills), "Kills"), stat(String(c.wins), "Wins"), stat(acc, "Accuracy")),
      ),
      this.lobbyBox,
    );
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
    this.chip.dispose();
    this.loadoutDispose?.();
    this.el.remove();
  }
}
