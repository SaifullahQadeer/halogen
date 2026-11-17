import type { PlayerSnapshot, WorldSnapshot } from "@halogen/shared";
import { h, hex } from "./dom";

export const rankPlayers = (players: PlayerSnapshot[]) =>
  [...players].sort((a, b) => b.kills - a.kills || b.score - a.score || a.deaths - b.deaths);

const accuracy = (p: PlayerSnapshot) => (p.shotsFired > 0 ? `${Math.round((p.shotsHit / p.shotsFired) * 100)}%` : "—");

const pingCell = (p: PlayerSnapshot, localId: string) => {
  if (p.isBot) return h("span", { class: "muted" }, "BOT");
  if (p.ping === undefined) return p.id === localId ? "—" : "—";
  const cls = p.ping > 150 ? "ping bad" : p.ping > 80 ? "ping warn" : "ping";
  return h("span", { class: cls }, `${p.ping}`);
};

export const scoreTable = (players: PlayerSnapshot[], localId: string) => {
  const online = players.some((p) => p.ping !== undefined);
  const cols = ["#", "Operator", "Kills", "Deaths", "Assists", "Acc.", "Score", ...(online ? ["Ping"] : [])];
  return h(
    "table",
    { class: "sb" },
    h("thead", null, h("tr", null, ...cols.map((t) => h("th", null, t)))),
    h(
      "tbody",
      null,
      rankPlayers(players).map((p, i) =>
        h(
          "tr",
          { class: `${p.id === localId ? "me" : ""}${p.alive ? "" : " dead-row"}` },
          h("td", { class: "rank" }, String(i + 1)),
          h(
            "td",
            null,
            h("div", { class: "pname" }, h("span", { class: "pdot", style: { background: hex(p.color) } }), p.name, p.isBot ? h("span", { class: "pbadge" }, "BOT") : p.id === localId ? h("span", { class: "pbadge", style: "color:var(--accent)" }, "YOU") : null),
          ),
          h("td", null, String(p.kills)),
          h("td", null, String(p.deaths)),
          h("td", null, String(p.assists)),
          h("td", null, accuracy(p)),
          h("td", null, String(p.score)),
          online ? h("td", null, pingCell(p, localId)) : null,
        ),
      ),
    ),
  );
};

/** Hold-to-show scoreboard; rebuilt at a low rate while visible. */
export class Scoreboard {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private sub: HTMLElement;
  private lastBuild = 0;

  constructor(mapName: string) {
    this.body = h("div");
    this.sub = h("span");
    this.el = h("div", { class: "scoreboard panel hidden" }, h("div", { class: "sb-head" }, h("h3", null, `Free-for-all · ${mapName}`), this.sub), this.body);
  }

  update(visible: boolean, snap: WorldSnapshot, localId: string) {
    this.el.classList.toggle("hidden", !visible);
    if (!visible) return;
    const now = performance.now();
    if (now - this.lastBuild < 250) return;
    this.lastBuild = now;
    this.sub.textContent = `First to ${snap.killLimit}`;
    this.body.replaceChildren(scoreTable(snap.players, localId));
  }
}
