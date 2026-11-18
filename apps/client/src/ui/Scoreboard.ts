import { TEAM_COLORS, TEAM_NAMES, teamIndex, type PlayerSnapshot, type WorldSnapshot } from "@halogen/shared";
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

/** Team A (blue, index 1) first, then Team B (red, index 0): the match lobby's order. */
const TEAM_ORDER = [1, 0] as const;

/**
 * Team modes: one section per team (name, team score, player count, its own
 * ranked table) so everyone sees at a glance who is on which side. FFA: one table.
 */
export const scoreTables = (snap: WorldSnapshot, localId: string) => {
  // Players still on the team-pick screen (pending) aren't in the match yet.
  const inMatch = snap.players.filter((p) => !p.pending);
  if (snap.mode !== "tdm") return scoreTable(inMatch, localId);
  const myTeam = teamIndex(snap.players.find((p) => p.id === localId)?.color ?? -1);
  return h(
    "div",
    { class: "sb-teams" },
    TEAM_ORDER.map((t) => {
      const players = inMatch.filter((p) => teamIndex(p.color) === t);
      return h(
        "section",
        { class: `sb-team${t === myTeam ? " mine" : ""}`, style: `--team:${hex(TEAM_COLORS[t])}` },
        h(
          "div",
          { class: "sb-team-head" },
          h("b", null, TEAM_NAMES[t]),
          t === myTeam ? h("span", { class: "sb-you" }, "Your team") : null,
          h("span", { class: "sb-count" }, `${players.length} ${players.length === 1 ? "player" : "players"}`),
          h("strong", null, String(snap.teamScores[t])),
        ),
        players.length ? scoreTable(players, localId) : h("div", { class: "sb-empty" }, "Nobody on this team"),
      );
    }),
  );
};

/** Hold-to-show scoreboard; rebuilt at a low rate while visible. */
export class Scoreboard {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private sub: HTMLElement;
  private title: HTMLElement;
  private lastBuild = 0;

  constructor(private readonly mapName: string) {
    this.body = h("div");
    this.sub = h("span");
    this.title = h("h3", null, mapName);
    this.el = h("div", { class: "scoreboard panel hidden" }, h("div", { class: "sb-head" }, this.title, this.sub), this.body);
  }

  update(visible: boolean, snap: WorldSnapshot, localId: string) {
    this.el.classList.toggle("hidden", !visible);
    if (!visible) return;
    const now = performance.now();
    if (now - this.lastBuild < 250) return;
    this.lastBuild = now;
    // The snapshot's mode is the server's (the online prediction world always runs FFA).
    this.title.textContent = `${snap.mode === "tdm" ? "Team deathmatch" : "Free-for-all"} · ${this.mapName}`;
    this.sub.textContent = `First to ${snap.killLimit}`;
    this.body.replaceChildren(scoreTables(snap, localId));
  }
}
