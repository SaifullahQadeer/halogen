import { MAX_PLAYERS, TEAM_COLORS, teamIndex, type BotDifficulty, type LobbySettings, type MatchMode, type PlayerSnapshot, type WorldSnapshot } from "@halogen/shared";
import { lastServerInfo, onlineRef } from "../net/OnlineService";
import type { Session } from "../session/Session";
import { field, segmented, slider } from "./controls";
import { clear, h, hex, setText } from "./dom";
import { copyRow, displayUrl, inviteLinks } from "./share";

/** Display order and labels of the two teams: Team A is blue (team index 1), Team B red (index 0). */
export const TEAM_SIDES = [
  { team: 1 as const, name: "Team A", short: "A" },
  { team: 0 as const, name: "Team B", short: "B" },
];

/** Lobby controls an online session may offer (optional: older servers / offline sessions have none). */
export interface LobbyControls {
  /** Arena code others type to join. */
  readonly roomId?: string;
  /** Switch side (team index: 0 red / Team B, 1 blue / Team A). */
  setTeam?(team: 0 | 1): void;
  /** Host: move another player to a side. */
  assignTeam?(player: string, team: 0 | 1): void;
  /** Member: ready / not ready (Start needs every member ready). */
  setReady?(ready: boolean): void;
  isReady?(id: string): boolean;
  /** Host: start the match. */
  startMatch?(): void;
  /** Host: change match settings while waiting. */
  setLobbySettings?(p: Partial<LobbySettings>): void;
}

export interface MatchLobbyCallbacks {
  /** Capture the mouse and walk your side while waiting. */
  onPlay: () => void;
  /** Loadout & settings (pause menu). */
  onMenu: () => void;
  onLeave: () => void;
}

const DIFF_LABEL: Record<BotDifficulty, string> = { easy: "Recruit", normal: "Veteran", hard: "Elite" };
const KILL_OPTIONS = [10, 25, 40];
const TIME_OPTIONS = [
  { value: 300, label: "5 min" },
  { value: 480, label: "8 min" },
  { value: 720, label: "12 min" },
  { value: 0, label: "None" },
];
const modeLabel = (m: MatchMode) => (m === "ffa" ? "Free-for-all" : "Team deathmatch");
const fmtLimit = (s: number) => (s > 0 ? `${Math.round(s / 60)} min` : "None");

// FNV-style rolling hash: lets update() run every tick without building strings.
const mix = (hash: number, v: number) => Math.imul(hash ^ v, 16777619) >>> 0;
const mixStr = (hash: number, s: string) => {
  for (let i = 0; i < s.length; i++) hash = mix(hash, s.charCodeAt(i));
  return mix(hash, 0x2f);
};

/**
 * Pre-match lobby of an online arena (phase "waiting"): who is on which team,
 * side switching, the host's match settings and Start. The DOM is rebuilt
 * only when the roster or the settings actually change (hashed per tick).
 */
export class MatchLobby {
  readonly el: HTMLElement;
  private readonly ctl: Session & LobbyControls;
  private readonly sub: HTMLElement;
  private readonly invite: HTMLElement;
  private readonly teamsEl: HTMLElement;
  private readonly settingsEl: HTMLElement;
  private readonly startEl: HTMLElement;
  private rosterHash = -1;
  private settingsHash = -1;
  private lastTick = -1;
  private infoShown: unknown = undefined;
  private builtHost: boolean | null = null;
  private starting = false;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private switching = -1;
  private pending: Partial<LobbySettings> = {};
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private snap: WorldSnapshot | null = null;
  private readonly people: HTMLElement;
  private peopleKey = "";
  /** Presence id → when we invited them (button shows "Invited" for a while). */
  private invited = new Map<string, number>();
  private unsubOnline: (() => void) | null = null;

  constructor(
    session: Session,
    private readonly cb: MatchLobbyCallbacks,
  ) {
    this.ctl = session as Session & LobbyControls;
    this.sub = h("p");
    this.invite = h("div", { class: "set-card ml-invite" });
    this.people = h("div", { class: "set-card ml-people" });
    this.unsubOnline = onlineRef.current?.onChange(() => this.renderPeople()) ?? null;
    this.teamsEl = h("div", { class: "ml-teams" });
    this.settingsEl = h("div", { class: "set-card ml-settings" });
    this.startEl = h("div", { class: "ml-start" });
    this.el = h(
      "div",
      { class: "overlay match-lobby-overlay" },
      h(
        "div",
        { class: "dialog panel match-lobby", attrs: { role: "dialog", "aria-modal": "true", "aria-label": "Match lobby" } },
        h(
          "div",
          { class: "panel-head" },
          h("div", null, h("h2", null, session.title || "Arena"), this.sub),
          h(
            "div",
            { class: "ml-head-actions" },
            h("span", { class: "tag lobby" }, "Group"),
            // Always visible way out of the group (the footer can scroll off on short windows).
            h("button", { class: "btn small danger", attrs: { type: "button" }, onclick: () => this.cb.onLeave() }, "Leave group"),
          ),
        ),
        h(
          "div",
          { class: "panel-body" },
          h("div", { class: "ml-grid" }, h("div", { class: "ml-main" }, this.teamsEl, this.people, this.invite), h("div", { class: "ml-side" }, this.settingsEl, this.startEl)),
        ),
        h(
          "div",
          { class: "panel-foot ml-foot" },
          h("button", { class: "btn danger", attrs: { type: "button" }, onclick: () => this.cb.onLeave() }, "Leave group"),
          h("span", { class: "ml-foot-gap" }),
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => this.cb.onMenu() }, "Loadout & settings"),
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => this.cb.onPlay() }, "Walk around"),
        ),
      ),
    );
  }

  /** Called when the overlay is (re)shown: clear transient button states and redraw. */
  reset() {
    this.starting = false;
    this.switching = -1;
    clearTimeout(this.startTimer);
    this.rosterHash = this.settingsHash = -1;
    this.lastTick = -1;
  }

  /** Cheap per-frame entry point: re-hashes once per new snapshot, rebuilds only what changed. */
  update(snap: WorldSnapshot) {
    if (snap.tick === this.lastTick && this.rosterHash !== -1) return;
    this.lastTick = snap.tick;
    this.snap = snap;
    const isHost = this.isHost(snap);
    const mode = snap.lobby?.mode ?? snap.mode;

    let rh = mixStr(2166136261, mode);
    rh = mixStr(rh, snap.hostId ?? "");
    for (const p of snap.players) {
      if (p.isBot) continue;
      rh = mixStr(rh, p.id);
      rh = mixStr(rh, p.name);
      rh = mix(rh, p.color);
      rh = mix(rh, this.ctl.isReady?.(p.id) ? 1 : 0);
    }
    if (rh !== this.rosterHash) {
      this.rosterHash = rh;
      this.switching = -1;
      this.renderRoster(snap, mode);
      this.renderStart(snap, isHost);
      this.renderSub(snap, mode);
    }

    const l = snap.lobby;
    let sh = mix(2166136261, isHost ? 1 : 2);
    if (l) {
      sh = mixStr(sh, l.mode);
      sh = mix(sh, l.botFill);
      sh = mixStr(sh, l.botDifficulty);
      sh = mix(sh, l.killLimit);
      sh = mix(sh, l.timeLimit);
    } else sh = mixStr(sh, snap.mode);
    if (sh !== this.settingsHash) {
      this.settingsHash = sh;
      // The host's own controls stay put while they edit (rebuilding would cut a slider drag);
      // they are built once per hosting stint, or again when the server's settings first arrive.
      if (!isHost || this.builtHost !== true || !this.settingsEl.firstChild || this.settingsEl.dataset.live !== String(!!l)) this.renderSettings(snap, isHost);
      this.renderSub(snap, mode);
      this.renderStart(snap, isHost);
    }

    if (!this.people.firstChild) this.renderPeople();
    const info = lastServerInfo();
    if (info !== this.infoShown) {
      this.infoShown = info;
      this.renderInvite();
    }
  }

  private isHost(snap: WorldSnapshot) {
    return !!snap.hostId && snap.hostId === this.ctl.localId;
  }

  private hostName(snap: WorldSnapshot) {
    const host = snap.hostId ? snap.players.find((p) => p.id === snap.hostId) : undefined;
    return host?.name ?? "the host";
  }

  private renderSub(snap: WorldSnapshot, mode: MatchMode) {
    const humans = snap.players.reduce((n, p) => n + (p.isBot ? 0 : 1), 0);
    setText(this.sub, `${this.ctl.map.name} · ${modeLabel(mode)} · ${humans} player${humans === 1 ? "" : "s"} · waiting for ${this.isHost(snap) ? "you" : this.hostName(snap)} to start`);
  }

  private renderInvite() {
    clear(this.invite);
    this.invite.append(h("h3", null, "Invite friends"));
    const code = this.ctl.roomId;
    const links = inviteLinks(lastServerInfo());
    if (links.pub) this.invite.append(field("Game link (anyone can open it)", copyRow(displayUrl(links.pub), "Public game link")));
    if (links.lan) this.invite.append(field("Same Wi-Fi link", copyRow(displayUrl(links.lan), "LAN game link")));
    if (code) this.invite.append(field("Arena code (Home › Join with code)", copyRow(code, "Arena code", "ml-code")));
    this.invite.append(h("p", { class: "hint" }, "Private group: only invited players or anyone with the code can join."));
  }

  /** Players online in the menus: the host (or anyone in the group) invites them in. */
  private renderPeople() {
    const o = onlineRef.current;
    const code = this.ctl.roomId ?? "";
    const list = o && o.subscribed ? o.presence.filter((p) => p.id !== o.selfId && !p.group) : [];
    const now = Date.now();
    const key = JSON.stringify([!!o?.subscribed, code, list.map((p) => [p.id, p.name, (this.invited.get(p.id) ?? 0) > now - 15000])]);
    if (key === this.peopleKey) return;
    this.peopleKey = key;
    clear(this.people);
    this.people.append(h("h3", null, "Invite players"));
    if (!o?.subscribed || !code) {
      this.people.append(h("p", { class: "hint" }, "Share the arena code below: friends type it on Home › Join with code."));
      return;
    }
    if (!list.length) {
      this.people.append(h("p", { class: "hint" }, "Nobody else is in the menus right now. Players who open the game show up here."));
      return;
    }
    for (const p of list) {
      const sent = (this.invited.get(p.id) ?? 0) > now - 15000;
      const btn = h(
        "button",
        {
          class: `btn small${sent ? "" : " primary"}`,
          attrs: { type: "button", disabled: sent },
          onclick: () => {
            if (!o.sendInvite(p.id, code)) return;
            this.invited.set(p.id, Date.now());
            this.peopleKey = "";
            this.renderPeople();
            setTimeout(() => {
              this.peopleKey = "";
              this.renderPeople();
            }, 15100);
          },
        },
        sent ? "Invited" : "Invite",
      );
      this.people.append(h("div", { class: "ml-person" }, h("span", { class: "person-dot" }), h("b", null, p.name), btn));
    }
  }

  private playerRow(p: PlayerSnapshot, snap: WorldSnapshot) {
    const you = p.id === this.ctl.localId;
    const host = p.id === snap.hostId;
    // The host moves teammates between sides (team mode only).
    const mode = snap.lobby?.mode ?? snap.mode;
    const canMove = this.isHost(snap) && mode !== "ffa" && !!this.ctl.assignTeam && !you;
    const other = (teamIndex(p.color) === 0 ? 1 : 0) as 0 | 1;
    return h(
      "div",
      { class: `ml-player${you ? " you" : ""}` },
      h("span", { class: "person-dot", style: `--c:${hex(p.color)}` }),
      h("b", null, p.name),
      you ? h("small", null, "you") : null,
      host ? h("span", { class: "ml-host", attrs: { title: "Host" } }, h("i", { class: "ml-crown" }), "Host") : h("small", { class: this.ctl.isReady?.(p.id) ? "rdy on" : "rdy" }, this.ctl.isReady?.(p.id) ? "Ready" : "Not ready"),
      canMove
        ? h(
            "button",
            {
              class: "btn small ml-move",
              attrs: { type: "button", title: `Move to ${TEAM_SIDES.find((t) => t.team === other)!.name}` },
              onclick: () => this.ctl.assignTeam?.(p.id, other),
            },
            `→ ${TEAM_SIDES.find((t) => t.team === other)!.short}`,
          )
        : null,
    );
  }

  private renderRoster(snap: WorldSnapshot, mode: MatchMode) {
    clear(this.teamsEl);
    const humans = snap.players.filter((p) => !p.isBot);
    const me = humans.find((p) => p.id === this.ctl.localId);
    if (mode === "ffa") {
      this.teamsEl.classList.add("ffa");
      this.teamsEl.append(
        h(
          "div",
          { class: "ml-team" },
          h("div", { class: "ml-team-head" }, h("b", null, "Players"), h("span", null, `${humans.length} / ${MAX_PLAYERS}`)),
          h("div", { class: "ml-list" }, humans.map((p) => this.playerRow(p, snap))),
          h("p", { class: "hint" }, "Free-for-all: everyone for themselves."),
        ),
      );
      return;
    }
    this.teamsEl.classList.remove("ffa");
    const myTeam = me ? teamIndex(me.color) : -1;
    for (const side of TEAM_SIDES) {
      const list = humans.filter((p) => teamIndex(p.color) === side.team);
      const mine = myTeam === side.team;
      const switching = this.switching === side.team;
      const btn = h(
        "button",
        {
          class: `btn small block${mine ? "" : " ml-join"}`,
          attrs: { type: "button", disabled: mine || switching || !this.ctl.setTeam },
          onclick: () => {
            if (!this.ctl.setTeam) return;
            this.switching = side.team;
            btn.textContent = "Switching…";
            btn.setAttribute("disabled", "");
            this.ctl.setTeam(side.team);
          },
        },
        mine ? "Your team" : switching ? "Switching…" : `Join ${side.name}`,
      );
      this.teamsEl.append(
        h(
          "div",
          { class: `ml-team${mine ? " mine" : ""}`, style: `--c:${hex(TEAM_COLORS[side.team])}` },
          h("div", { class: "ml-team-head" }, h("b", null, side.name), h("span", null, `${list.length} player${list.length === 1 ? "" : "s"}`)),
          h("div", { class: "ml-list" }, list.length ? list.map((p) => this.playerRow(p, snap)) : h("div", { class: "person-empty" }, "Nobody yet")),
          btn,
        ),
      );
    }
  }

  private renderStart(snap: WorldSnapshot, isHost: boolean) {
    clear(this.startEl);
    if (isHost) {
      const btn = h(
        "button",
        {
          class: "btn primary large block deploy-big ml-start-btn",
          attrs: { type: "button", disabled: this.starting || !this.ctl.startMatch },
          onclick: () => {
            if (!this.ctl.startMatch || this.starting) return;
            this.flush();
            this.starting = true;
            btn.textContent = "Starting…";
            btn.setAttribute("disabled", "");
            this.ctl.startMatch();
            // If the server ignores it (not host any more, old server), let them try again.
            clearTimeout(this.startTimer);
            this.startTimer = setTimeout(() => {
              this.starting = false;
              if (this.snap) this.renderStart(this.snap, this.isHost(this.snap));
            }, 4000);
          },
        },
        this.starting ? "Starting…" : "Start match",
      );
      const bots = snap.lobby?.botFill ?? 0;
      const members = snap.players.filter((p) => !p.isBot && p.id !== snap.hostId);
      const ready = members.filter((p) => this.ctl.isReady?.(p.id)).length;
      const allReady = !this.ctl.isReady || ready === members.length;
      if (!allReady) {
        btn.setAttribute("disabled", "");
        btn.textContent = `Ready ${ready} / ${members.length}`;
      }
      this.startEl.append(btn, h("div", { class: "cta-line" }, `${members.length ? `${ready}/${members.length} ready · ` : ""}${bots > 0 ? `${bots} bots join at start` : "No bots · humans only"}`));
    } else if (this.ctl.setReady) {
      const ready = !!this.ctl.isReady?.(this.ctl.localId);
      this.startEl.append(
        h(
          "button",
          { class: `btn large block deploy-big${ready ? " is-ready" : " primary"}`, attrs: { type: "button" }, onclick: () => this.ctl.setReady?.(!ready) },
          ready ? "Ready ✓" : "Ready up",
        ),
        h("div", { class: "cta-line" }, ready ? `Waiting for ${this.hostName(snap)} to start…` : "The host can start once everyone is ready"),
      );
    } else {
      this.startEl.append(h("div", { class: "ml-waiting" }, h("span", { class: "spinner" }), "Waiting for ", h("b", null, this.hostName(snap)), " to start…"));
    }
  }

  private renderSettings(snap: WorldSnapshot, isHost: boolean) {
    clear(this.settingsEl);
    this.builtHost = isHost;
    const l: LobbySettings = snap.lobby ?? {
      mode: snap.mode,
      botFill: this.ctl.settings.botCount,
      botDifficulty: this.ctl.settings.botDifficulty,
      killLimit: snap.killLimit,
      timeLimit: this.ctl.settings.timeLimit,
    };
    this.settingsEl.dataset.live = String(!!snap.lobby);
    this.settingsEl.append(h("h3", null, isHost ? "Match settings" : "Match settings · set by host"));
    if (!isHost) {
      const row = (k: string, v: string) => h("div", { class: "op-row" }, h("span", null, k), h("b", null, v));
      this.settingsEl.append(
        row("Mode", modeLabel(l.mode)),
        row("Bot fill", l.botFill > 0 ? `${l.botFill} · ${DIFF_LABEL[l.botDifficulty]}` : "None"),
        row("Kill limit", String(l.killLimit)),
        row("Time limit", fmtLimit(l.timeLimit)),
      );
      return;
    }
    const can = !!this.ctl.setLobbySettings;
    const kills = KILL_OPTIONS.includes(l.killLimit) ? KILL_OPTIONS : [...KILL_OPTIONS, l.killLimit].sort((a, b) => a - b);
    const times = TIME_OPTIONS.some((t) => t.value === l.timeLimit) ? TIME_OPTIONS : [...TIME_OPTIONS, { value: l.timeLimit, label: fmtLimit(l.timeLimit) }];
    this.settingsEl.append(
      field(
        "Mode",
        segmented<MatchMode>({
          full: true,
          options: [
            { value: "tdm", label: "Team DM" },
            { value: "ffa", label: "Free-for-all" },
          ],
          value: l.mode,
          onChange: (v) => this.send({ mode: v }, true),
        }),
      ),
      slider({ label: "Bot fill", min: 0, max: MAX_PLAYERS - 1, step: 1, value: l.botFill, hint: "Added when the match starts, balanced across teams", onInput: (v) => this.send({ botFill: v }) }),
      field(
        "Bot difficulty",
        segmented<BotDifficulty>({ full: true, options: (["easy", "normal", "hard"] as const).map((v) => ({ value: v, label: DIFF_LABEL[v] })), value: l.botDifficulty, onChange: (v) => this.send({ botDifficulty: v }, true) }),
      ),
      field("Kill limit", segmented<number>({ full: true, options: kills.map((v) => ({ value: v, label: String(v) })), value: l.killLimit, onChange: (v) => this.send({ killLimit: v }, true) })),
      field("Time limit", segmented<number>({ full: true, options: times, value: l.timeLimit, onChange: (v) => this.send({ timeLimit: v }, true) })),
    );
    if (!can) this.settingsEl.append(h("p", { class: "hint" }, "This server doesn't support changing settings in the lobby."));
  }

  /** Coalesce edits (slider drags) into at most one message per 120 ms. */
  private send(p: Partial<LobbySettings>, now = false) {
    Object.assign(this.pending, p);
    if (now) {
      this.flush();
      return;
    }
    if (this.flushTimer === undefined) this.flushTimer = setTimeout(() => this.flush(), 120);
  }

  private flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const p = this.pending;
    this.pending = {};
    if (Object.keys(p).length) this.ctl.setLobbySettings?.(p);
  }

  dispose() {
    this.flush();
    clearTimeout(this.startTimer);
    this.unsubOnline?.();
    this.unsubOnline = null;
    this.el.remove();
  }
}
