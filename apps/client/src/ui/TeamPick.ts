import { TEAM_COLORS, TEAM_NAMES, teamIndex, type MatchMode, type PlayerSnapshot, type WorldSnapshot } from "@halogen/shared";
import type { Session } from "../session/Session";
import { clear, h, hex, setText } from "./dom";
import { TEAM_SIDES } from "./MatchLobby";

export interface TeamPickCallbacks {
  /** Loadout & settings (pause menu; its resume returns here). */
  onMenu: () => void;
  onLeave: () => void;
}

/** How long a Join button stays "Joining…" if the server never answers. */
const DEPLOY_RETRY_MS = 4000;

const modeLabel = (m: MatchMode) => (m === "ffa" ? "Free-for-all" : "Team deathmatch");

const fmtClock = (s: number) => {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

const byKills = (a: PlayerSnapshot, b: PlayerSnapshot) => b.kills - a.kills || b.score - a.score || a.deaths - b.deaths;

// FNV-style rolling hash (same as MatchLobby): update() can run every tick without building strings.
const mix = (hash: number, v: number) => Math.imul(hash ^ v, 16777619) >>> 0;
const mixStr = (hash: number, s: string) => {
  for (let i = 0; i < s.length; i++) hash = mix(hash, s.charCodeAt(i));
  return mix(hash, 0x2f);
};

/**
 * "Join live match" screen: shown while the local player is `pending` (joined a
 * running arena from its room card or arena code). Both teams side by side with
 * their members, live scores and head counts; picking a side sends Msg.Deploy.
 * Shares the match lobby's look (ml-* styles). The roster is rebuilt only when
 * it actually changes (hashed per snapshot); the clock is a diffed text write.
 */
export class TeamPick {
  readonly el: HTMLElement;
  private readonly ctl: Session;
  private readonly sub: HTMLElement;
  private readonly phaseTag: HTMLElement;
  private readonly clockLabel: HTMLElement;
  private readonly clock: HTMLElement;
  private readonly scoreLine: HTMLElement;
  private readonly teamsEl: HTMLElement;
  private readonly hint: HTMLElement;
  private rosterHash = -1;
  private lastTick = -1;
  private clockSec = -1;
  private clockPhase = "";
  /** Team being deployed to (0 / 1, 2 = FFA), -1 when idle. */
  private deploying = -1;
  private deployTimer: ReturnType<typeof setTimeout> | undefined;
  private snap: WorldSnapshot | null = null;

  constructor(
    session: Session,
    private readonly cb: TeamPickCallbacks,
  ) {
    this.ctl = session;
    this.sub = h("p");
    this.phaseTag = h("span", { class: "tag teal" }, "In match");
    this.clockLabel = h("span", null, "Time left");
    this.clock = h("b", null, "–");
    this.scoreLine = h("div", { class: "tp-scoreline" });
    this.teamsEl = h("div", { class: "ml-teams tp-teams" });
    this.hint = h("p", { class: "hint tp-hint" });
    this.el = h(
      "div",
      { class: "overlay match-lobby-overlay team-pick-overlay" },
      h(
        "div",
        { class: "dialog panel match-lobby team-pick", attrs: { role: "dialog", "aria-modal": "true", "aria-label": "Choose a team" } },
        h("div", { class: "panel-head" }, h("div", null, h("h2", null, session.title || "Arena"), this.sub), this.phaseTag),
        h(
          "div",
          { class: "panel-body" },
          h("div", { class: "tp-status" }, h("div", { class: "tp-clock" }, this.clock, this.clockLabel), this.scoreLine),
          this.teamsEl,
          this.hint,
        ),
        h(
          "div",
          { class: "panel-foot ml-foot" },
          h("button", { class: "btn danger", attrs: { type: "button" }, onclick: () => this.cb.onLeave() }, "Leave arena"),
          h("span", { class: "ml-foot-gap" }),
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => this.cb.onMenu() }, "Loadout & settings"),
        ),
      ),
    );
  }

  /**
   * Called when the overlay is (re)shown: force a redraw. A deploy in flight
   * keeps its state (back from the loadout menu) unless `fresh` (newly pending).
   */
  reset(fresh = false) {
    if (fresh) {
      this.deploying = -1;
      clearTimeout(this.deployTimer);
    }
    this.rosterHash = -1;
    this.lastTick = -1;
    this.clockSec = -1;
    this.clockPhase = "";
  }

  /** Cheap per-frame entry point: re-hashes once per new snapshot, rebuilds only what changed. */
  update(snap: WorldSnapshot) {
    if (snap.tick === this.lastTick && this.rosterHash !== -1) return;
    this.lastTick = snap.tick;
    this.snap = snap;

    // Clock: integer seconds (and the phase) decide whether the text changes.
    const ended = snap.phase === "ended";
    const sec = ended ? Math.ceil(snap.nextMatchIn ?? 0) : snap.timeLeft > 0 ? Math.ceil(snap.timeLeft) : -2;
    if (sec !== this.clockSec || snap.phase !== this.clockPhase) {
      const phaseChanged = snap.phase !== this.clockPhase;
      this.clockSec = sec;
      this.clockPhase = snap.phase;
      setText(this.clock, ended ? (sec > 0 ? `${sec}s` : "–") : sec === -2 ? "∞" : fmtClock(sec));
      if (phaseChanged) {
        setText(this.clockLabel, ended ? "Next match in" : "Time left");
        setText(this.phaseTag, ended ? "Intermission" : "In match");
        this.phaseTag.className = `tag${ended ? "" : " teal"}`;
      }
    }

    let rh = mixStr(2166136261, snap.mode);
    rh = mixStr(rh, snap.phase);
    rh = mix(rh, snap.killLimit);
    rh = mix(rh, snap.teamScores[0]);
    rh = mix(rh, snap.teamScores[1]);
    rh = mix(rh, this.deploying + 7);
    rh = mix(rh, this.ctl.deploy ? 1 : 0);
    for (const p of snap.players) {
      if (p.pending) continue;
      rh = mixStr(rh, p.id);
      rh = mixStr(rh, p.name);
      rh = mix(rh, p.color);
      rh = mix(rh, p.kills);
      rh = mix(rh, p.deaths);
      rh = mix(rh, p.isBot ? 1 : 0);
    }
    if (rh !== this.rosterHash) {
      this.rosterHash = rh;
      this.render(snap);
    }
  }

  private render(snap: WorldSnapshot) {
    const mode = snap.mode;
    const active = snap.players.filter((p) => !p.pending);
    const humans = active.reduce((n, p) => n + (p.isBot ? 0 : 1), 0);
    const bots = active.length - humans;
    setText(
      this.sub,
      `${this.ctl.map.name} · ${modeLabel(mode)} · First to ${snap.killLimit} · ${humans} player${humans === 1 ? "" : "s"}${bots ? ` + ${bots} bot${bots === 1 ? "" : "s"}` : ""}`,
    );
    clear(this.teamsEl);
    clear(this.scoreLine);
    const can = !!this.ctl.deploy;
    if (mode === "ffa") {
      this.teamsEl.classList.add("ffa");
      const ranked = active.sort(byKills);
      const leader = ranked[0];
      if (leader) this.scoreLine.append(h("span", null, "Leader "), h("b", null, leader.name), h("span", null, ` · ${leader.kills} kill${leader.kills === 1 ? "" : "s"}`));
      const btn = this.joinButton(2, "Join match", true, can);
      this.teamsEl.append(
        h(
          "div",
          { class: "ml-team" },
          h("div", { class: "ml-team-head" }, h("b", null, "Players"), h("span", null, `${ranked.length} in match`)),
          h("div", { class: "ml-list" }, ranked.length ? ranked.map((p) => this.row(p)) : h("div", { class: "person-empty" }, "Nobody yet")),
          btn,
        ),
      );
      setText(this.hint, can ? "Free-for-all: everyone for themselves. You spawn with a few seconds of spawn shield." : "This server can't add you to a running match.");
      return;
    }
    this.teamsEl.classList.remove("ffa");
    // Suggest the smaller side (bots count: the server balances on everyone); on a tie, the side that's behind.
    const count = [0, 0];
    for (const p of active) {
      const t = teamIndex(p.color);
      if (t >= 0) count[t]++;
    }
    const suggested = count[0] !== count[1] ? (count[0] < count[1] ? 0 : 1) : snap.teamScores[0] !== snap.teamScores[1] ? (snap.teamScores[0] < snap.teamScores[1] ? 0 : 1) : -1;
    const [a, b] = TEAM_SIDES;
    this.scoreLine.append(
      h("b", { style: `color:${hex(TEAM_COLORS[a.team])}` }, `${a.name} ${snap.teamScores[a.team]}`),
      h("span", null, " : "),
      h("b", { style: `color:${hex(TEAM_COLORS[b.team])}` }, `${snap.teamScores[b.team]} ${b.name}`),
    );
    for (const side of TEAM_SIDES) {
      const list = active.filter((p) => teamIndex(p.color) === side.team).sort(byKills);
      const sug = suggested === side.team;
      this.teamsEl.append(
        h(
          "div",
          { class: `ml-team tp-team${sug ? " suggested" : ""}`, style: `--c:${hex(TEAM_COLORS[side.team])}` },
          h(
            "div",
            { class: "ml-team-head" },
            h("b", null, side.name),
            sug ? h("span", { class: "tp-suggest" }, "Suggested") : null,
            h("strong", { class: "tp-score", attrs: { title: `${TEAM_NAMES[side.team]} kills` } }, String(snap.teamScores[side.team])),
          ),
          h("div", { class: "tp-meta" }, `${list.length} player${list.length === 1 ? "" : "s"}`),
          h("div", { class: "ml-list" }, list.length ? list.map((p) => this.row(p)) : h("div", { class: "person-empty" }, "Nobody yet")),
          this.joinButton(side.team, `Join ${side.name}`, sug, can),
        ),
      );
    }
    setText(this.hint, can ? "Pick a side to deploy. You spawn at your team's base with a few seconds of spawn shield." : "This server can't add you to a running match.");
  }

  private row(p: PlayerSnapshot) {
    return h(
      "div",
      { class: "ml-player" },
      h("span", { class: "person-dot", style: `--c:${hex(p.color)}` }),
      h("b", null, p.name),
      p.isBot ? h("span", { class: "tp-bot" }, "Bot") : null,
      h("span", { class: "tp-kd", attrs: { title: "Kills / deaths" } }, `${p.kills} / ${p.deaths}`),
    );
  }

  private joinButton(team: number, label: string, primary: boolean, can: boolean) {
    const busy = this.deploying >= 0;
    const mine = this.deploying === team;
    return h(
      "button",
      {
        class: `btn block ${primary ? "primary" : "ml-join"} tp-join`,
        attrs: { type: "button", disabled: busy || !can },
        onclick: () => this.deploy(team),
      },
      mine ? "Joining…" : label,
    );
  }

  private deploy(team: number) {
    if (this.deploying >= 0 || !this.ctl.deploy) return;
    this.deploying = team;
    this.ctl.deploy(team === 0 || team === 1 ? team : undefined);
    this.rosterHash = -1;
    if (this.snap) this.update(this.snap);
    // If nothing happens (old server, dropped message), let them try again.
    clearTimeout(this.deployTimer);
    this.deployTimer = setTimeout(() => {
      this.deploying = -1;
      this.rosterHash = -1;
      this.lastTick = -1;
      if (this.snap) this.update(this.snap);
    }, DEPLOY_RETRY_MS);
  }

  dispose() {
    clearTimeout(this.deployTimer);
    this.el.remove();
  }
}
