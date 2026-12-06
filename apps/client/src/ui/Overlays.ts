import { TEAM_NAMES, teamIndex, WEAPONS, type PlayerSnapshot, type WeaponId, type WorldSnapshot, isTeamMode } from "@halogen/shared";
import type { Input } from "../core/Input";
import type { Settings } from "../core/Settings";
import { h, hex } from "./dom";
import { rankPlayers, scoreTables } from "./Scoreboard";
import { SettingsPanel } from "./SettingsPanel";
import { movementPanel } from "./MovementPanel";

export const clickToPlay = (text: string, sub: string, onClick: () => void) =>
  h("div", { class: "click-to-play", onclick: () => onClick() }, h("div", { class: "cta" }, text), h("div", { class: "muted" }, sub), h("div", { class: "pad-hint" }, "Controller: press A"));

export const confirmDialog = (title: string, body: string, confirmLabel: string, onConfirm: () => void, onCancel: () => void) =>
  h(
    "div",
    { class: "overlay" },
    h(
      "div",
      { class: "dialog panel", attrs: { role: "dialog", "aria-modal": "true" } },
      h("div", { class: "panel-head" }, h("div", null, h("h2", null, title), h("p", null, body))),
      h(
        "div",
        { class: "panel-foot" },
        h("button", { class: "btn", attrs: { type: "button" }, onclick: () => onCancel() }, "Cancel"),
        h("button", { class: "btn danger", attrs: { type: "button" }, onclick: () => onConfirm() }, confirmLabel),
      ),
    ),
  );

export interface PauseCallbacks {
  onResume: () => void;
  onLeave: () => void;
  /** Label of the resume button ("Back to lobby" when opened from the match lobby). */
  resumeLabel?: string;
}

/** Pause menu with a nested settings view. */
export const pauseMenu = (settings: Settings, input: Input, paused: boolean, cb: PauseCallbacks) => {
  const root = h("div", { class: "overlay" });
  const showMain = () => {
    root.replaceChildren(
      h(
        "div",
        { class: "dialog panel", attrs: { role: "dialog", "aria-modal": "true", "aria-label": "Pause menu" } },
        h("div", { class: "panel-head" }, h("div", null, h("h2", null, paused ? "Paused" : "Menu"), h("p", null, paused ? "The match is frozen while this menu is open." : "Online: the match keeps running and you stand still while this menu is open."))),
        h(
          "div",
          { class: "panel-body" },
          h(
            "div",
            { class: "pause-actions" },
            h("button", { class: "btn primary", attrs: { type: "button" }, onclick: () => cb.onResume() }, cb.resumeLabel ?? "Resume"),
            h("button", { class: "btn", attrs: { type: "button" }, onclick: () => showSettings() }, "Settings"),
            // Offline only: online play runs the server's movement values.
            paused ? h("button", { class: "btn", attrs: { type: "button" }, onclick: () => root.replaceChildren(movementPanel(() => showMain())) }, "Movement tuning") : null,
            h("button", { class: "btn danger", attrs: { type: "button" }, onclick: () => confirmLeave() }, "Leave match"),
          ),
        ),
      ),
    );
  };
  const showSettings = () => {
    const p = new SettingsPanel(settings, input, () => showMain());
    p.el.classList.add("dialog", "wide");
    root.replaceChildren(p.el);
  };
  const confirmLeave = () => {
    root.replaceChildren(
      confirmDialog("Leave match?", "Your progress in this match will be lost.", "Leave", () => cb.onLeave(), () => showMain()).firstElementChild!,
    );
  };
  showMain();
  return root;
};

/**
 * Elimination screen: who got you (name, their health, gun, range) on top, the respawn bar and
 * whose view you are watching at the bottom, and your own gun at the right. The camera sits in the
 * killer's eyes meanwhile (ClientGame).
 */
export class DeathScreen {
  readonly el: HTMLElement;
  private top: HTMLElement;
  private spectating: HTMLElement;
  private gun: HTMLElement;
  private fill: HTMLElement;
  private label: HTMLElement;
  private total = 0;

  constructor() {
    this.top = h("div", { class: "dz-top" });
    this.spectating = h("div", { class: "dz-spec" });
    this.gun = h("div", { class: "dz-gun" });
    this.fill = h("i");
    this.label = h("span", null, "Respawning");
    this.el = h(
      "div",
      { class: "death hidden" },
      this.top,
      this.gun,
      h("div", { class: "dz-bottom" }, this.spectating, h("div", { class: "dz-respawn" }, this.fill, this.label), h("div", { class: "dz-hint" }, "Esc · menu")),
    );
  }

  show(killer: PlayerSnapshot | undefined, weapon: WeaponId, headshot: boolean, selfKill: boolean, distance = 0, own?: WeaponId) {
    this.el.classList.remove("hidden");
    this.total = 0;
    if (own) {
      const w = WEAPONS[own];
      this.gun.replaceChildren(h("small", null, "Your gun"), h("b", null, w.name), h("span", null, `${w.role} · ${w.magSize} rounds`));
    }
    if (selfKill || !killer) {
      this.top.replaceChildren(h("small", null, "Eliminated"), h("b", { class: "dz-name" }, "Fell out of the arena"));
      this.spectating.replaceChildren();
      return;
    }
    const hp = Math.max(0, Math.ceil(killer.health));
    this.top.replaceChildren(
      h("small", null, "Eliminated by"),
      h("b", { class: "dz-name" }, killer.name),
      h("div", { class: "dz-hp", attrs: { title: `${hp} health left` } }, h("i", { style: `width:${Math.min(100, hp)}%` }), h("span", null, `${hp} HP`)),
      h("div", { class: "dz-meta" }, h("span", null, WEAPONS[weapon].name), h("span", null, `${Math.round(distance)} m`), headshot ? h("span", { class: "hs" }, "Headshot") : null),
    );
    this.spectating.replaceChildren(h("small", null, "Spectating"), h("b", null, killer.name));
  }

  update(respawnIn: number) {
    this.total = Math.max(this.total, respawnIn);
    const done = this.total > 0 ? 1 - respawnIn / this.total : 1;
    this.fill.style.transform = `scaleX(${done.toFixed(3)})`;
    this.label.textContent = respawnIn > 0.05 ? `Respawning in ${respawnIn.toFixed(1)}` : "Deploying";
  }

  hide() {
    this.el.classList.add("hidden");
  }
}

export interface ResultsCallbacks {
  onPlayAgain: () => void;
  onMenu: () => void;
  /** Online: the server starts the next match automatically after intermission. */
  online?: boolean;
  /** Online lobby room: after intermission the arena returns to its pre-match lobby. */
  lobby?: boolean;
}

/** End-of-match summary. */
export const resultsScreen = (snap: WorldSnapshot, localId: string, cb: ResultsCallbacks) => {
  const ranked = rankPlayers(snap.players);
  const me = snap.players.find((p) => p.id === localId)!;
  const place = ranked.findIndex((p) => p.id === localId) + 1;
  const winner = snap.players.find((p) => p.id === snap.winnerId);
  const team = isTeamMode(snap.mode) ? teamIndex(me.color) : -1;
  const winTeam = team >= 0 && winner ? teamIndex(winner.color) : -1;
  const won = team >= 0 ? winTeam === team : snap.winnerId === localId;
  const kd = me.deaths > 0 ? (me.kills / me.deaths).toFixed(2) : me.kills.toFixed(2);
  const acc = me.shotsFired > 0 ? `${Math.round((me.shotsHit / me.shotsFired) * 100)}%` : "—";
  const stat = (v: string, label: string) => h("div", { class: "r-stat" }, h("b", null, v), h("span", null, label));
  const suffix = place === 1 ? "st" : place === 2 ? "nd" : place === 3 ? "rd" : "th";
  return h(
    "div",
    { class: "screen results" },
    h("h1", { class: `r-title${won ? " win" : ""}` }, won ? "Victory" : "Match over"),
    h("p", { class: "r-sub" }, team >= 0 ? `${winTeam >= 0 ? `${TEAM_NAMES[winTeam]} wins` : "Draw"} · ${TEAM_NAMES[1]} ${snap.teamScores[1]} : ${snap.teamScores[0]} ${TEAM_NAMES[0]} · You placed ${place}${suffix}` : won ? "You topped the board." : winner ? `${winner.name} wins with ${winner.kills} kills · You placed ${place}${suffix}` : `You placed ${place}${suffix}`),
    h(
      "div",
      { class: "r-stats" },
      stat(`${place}${suffix}`, "Placement"),
      stat(String(me.kills), "Kills"),
      stat(String(me.deaths), "Deaths"),
      stat(kd, "K/D"),
      stat(acc, "Accuracy"),
      stat(String(me.headshots), "Headshots"),
    ),
    h("div", { class: "panel" }, scoreTables(snap, localId)),
    cb.online
      ? h(
          "div",
          { class: "actions" },
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => cb.onMenu() }, "Leave arena"),
          h("div", { class: "next-match" }, cb.lobby ? "Back to the lobby in " : "Next match in ", h("b", { attrs: { "data-countdown": "" } }, "–"), "s"),
        )
      : h(
          "div",
          { class: "actions" },
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => cb.onMenu() }, "Main menu"),
          h("button", { class: "btn primary", attrs: { type: "button" }, onclick: () => cb.onPlayAgain() }, "Play again"),
        ),
  );
};
