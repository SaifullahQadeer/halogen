import { TEAM_NAMES, teamIndex, WEAPONS, type Loadout, type PlayerSnapshot, type WeaponId, type WorldSnapshot } from "@halogen/shared";
import type { Input } from "../core/Input";
import type { Settings } from "../core/Settings";
import { h, hex } from "./dom";
import { loadoutPicker } from "./LoadoutPicker";
import { rankPlayers, scoreTables } from "./Scoreboard";
import { SettingsPanel } from "./SettingsPanel";

export const clickToPlay = (text: string, sub: string, onClick: () => void) =>
  h("div", { class: "click-to-play", onclick: () => onClick() }, h("div", { class: "cta" }, text), h("div", { class: "muted" }, sub));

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
  onLoadout: (l: Loadout) => void;
  /** Label of the resume button ("Back to lobby" when opened from the match lobby). */
  resumeLabel?: string;
}

/** Pause menu with nested loadout / settings views. */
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
            h("button", { class: "btn", attrs: { type: "button" }, onclick: () => showLoadout() }, "Loadout"),
            h("button", { class: "btn", attrs: { type: "button" }, onclick: () => showSettings() }, "Settings"),
            h("button", { class: "btn danger", attrs: { type: "button" }, onclick: () => confirmLeave() }, "Leave match"),
          ),
        ),
      ),
    );
  };
  const showLoadout = () => {
    let chosen = { ...settings.data.loadout };
    root.replaceChildren(
      h(
        "div",
        { class: "dialog wide panel" },
        h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Loadout"), h("p", null, "Applies on your next respawn."))),
        h("div", { class: "panel-body" }, loadoutPicker(chosen, (l) => (chosen = l), {
          get: (id) => settings.data.gunFinish[id] ?? "factory",
          set: (id, f) => settings.update((d) => (d.gunFinish = { ...d.gunFinish, [id]: f })),
        })),
        h(
          "div",
          { class: "panel-foot" },
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => showMain() }, "Back"),
          h(
            "button",
            {
              class: "btn primary",
              attrs: { type: "button" },
              onclick: () => {
                settings.update((d) => (d.loadout = chosen));
                cb.onLoadout(chosen);
                showMain();
              },
            },
            "Equip",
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

/** Death overlay with killer info, countdown and quick loadout change. */
export class DeathScreen {
  readonly el: HTMLElement;
  private timer: HTMLElement;
  private by: HTMLElement;
  private bar: HTMLElement;
  private total = 0;

  constructor() {
    this.timer = h("b", null, "3");
    this.by = h("div", { class: "d-card" });
    this.bar = h("i");
    this.el = h(
      "div",
      { class: "death hidden" },
      h("div", { class: "d-top" }, h("div", { class: "d-kicker" }, "You were"), h("div", { class: "d-title" }, "Eliminated")),
      this.by,
      h("div", { class: "d-timer" }, h("span", null, "Redeploying in ", this.timer, " s"), h("div", { class: "d-bar" }, this.bar)),
      h("div", { class: "d-hint" }, "Esc · change loadout for next life"),
    );
  }

  show(killer: PlayerSnapshot | undefined, weapon: WeaponId, headshot: boolean, selfKill: boolean, distance = 0) {
    this.el.classList.remove("hidden");
    this.total = 0;
    if (selfKill || !killer) {
      this.by.replaceChildren(h("div", { class: "d-label" }, "Cause"), h("div", { class: "d-name" }, "Fell out of the arena"));
      return;
    }
    this.by.replaceChildren(
      h("div", { class: "d-label" }, "Eliminated by"),
      h("div", { class: "d-name", style: { color: hex(killer.color) } }, killer.name),
      h(
        "div",
        { class: "d-stats" },
        h("span", null, h("small", null, "Weapon"), WEAPONS[weapon].name),
        h("span", null, h("small", null, "Range"), `${Math.round(distance)} m`),
        h("span", null, h("small", null, "Their health"), `${Math.max(0, Math.ceil(killer.health))}`),
        headshot ? h("span", { class: "hs" }, h("small", null, "Hit"), "Headshot") : null,
      ),
    );
  }

  update(respawnIn: number) {
    this.timer.textContent = respawnIn.toFixed(1);
    this.total = Math.max(this.total, respawnIn);
    this.bar.style.transform = `scaleX(${this.total > 0 ? (1 - respawnIn / this.total).toFixed(3) : "1"})`;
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
  const team = snap.mode === "tdm" ? teamIndex(me.color) : -1;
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
