import type { Room } from "@colyseus/sdk";
import { MAPS, MAX_PLAYERS, TEAM_NAMES, type BotDifficulty, type MatchMode, type MatchSettings } from "@halogen/shared";
import type { Input } from "../core/Input";
import type { OnlineService } from "../net/OnlineService";
import { OnlinePanel } from "./OnlinePanel";
import { bindingLabel, type Settings } from "../core/Settings";
import { levelOf, loadCareer } from "../core/Career";
import { field, segmented, slider } from "./controls";
import { clear, escapeName, h } from "./dom";
import { loadoutPicker } from "./LoadoutPicker";
import { mapPlan } from "./MapPlan";
import { SettingsPanel } from "./SettingsPanel";

export type Section = "play" | "online" | "loadout" | "settings";


export interface MainMenuCallbacks {
  onDeploy: (match: MatchSettings, name: string) => void;
  onJoinOnline: (room: Room) => void;
  /** Preview/load a map when it is picked in the menu. */
  onSelectMap?: (id: string) => void;
}

/** Title screen: match setup, loadout and settings over the live 3D map. */
export class MainMenu {
  readonly el: HTMLElement;
  private panel: HTMLElement;
  private navButtons = new Map<Section, HTMLButtonElement>();
  private section: Section = "play";
  private onlinePanel: OnlinePanel | null = null;
  private side: HTMLElement;
  private cta: HTMLElement;
  private chip: HTMLElement;
  private unsub: () => void;

  constructor(
    private readonly settings: Settings,
    private readonly input: Input,
    private readonly online: OnlineService,
    private readonly cb: MainMenuCallbacks,
    initial: Section = "play",
  ) {
    this.panel = h("div", { class: "menu-panel" });
    const nav = h("nav", { class: "lobby-tabs", attrs: { "aria-label": "Main menu" } });
    const items: { id: Section; label: string; sub: string }[] = [
      { id: "play", label: "Play", sub: "vs bots" },
      { id: "online", label: "Online", sub: "multiplayer" },
      { id: "loadout", label: "Loadout", sub: "weapons" },
      { id: "settings", label: "Settings", sub: "options" },
    ];
    for (const it of items) {
      const b = h("button", { class: "lobby-tab", attrs: { type: "button" }, onclick: () => this.show(it.id) }, h("span", null, it.label), h("small", null, it.sub));
      this.navButtons.set(it.id, b);
      nav.append(b);
    }
    const binds = settings.data.bindings;
    this.el = h(
      "div",
      { class: "screen menu" },
      h(
        "header",
        { class: "lobby-top" },
        h("div", { class: "lobby-brand" }, h("div", { class: "brand" }, "HALOGEN"), h("div", { class: "sub" }, "Arena combat · ", h("b", null, "Prototype 0.1"))),
        nav,
        (this.chip = h("div", { class: "lobby-chip" })),
      ),
      h("div", { class: "menu-left" }, this.panel),
      (this.cta = h("div", { class: "lobby-cta" })),
      (this.side = h("aside", { class: "menu-side" })),
      h(
        "footer",
        { class: "menu-foot" },
        h("span", null, "Desktop browser · mouse & keyboard"),
        h(
          "div",
          { class: "keys" },
          h("span", null, `${bindingLabel(binds.forward)}${bindingLabel(binds.left)}${bindingLabel(binds.back)}${bindingLabel(binds.right)} move`),
          h("span", null, `${bindingLabel(binds.sprint)} sprint`),
          h("span", null, `${bindingLabel(binds.crouch)} crouch / slide`),
          h("span", null, "Esc pause"),
        ),
      ),
    );
    this.show(initial);
    this.el.classList.toggle("wide", initial === "settings" || initial === "loadout");
    this.el.classList.toggle("no-side", initial !== "play");
    this.renderSide();
    this.renderStatus();
    this.unsub = settings.onChange(() => this.renderStatus());
  }

  /** Right column: match settings for offline play (built once; status updates go through renderStatus). */
  private renderSide() {
    const d = this.settings.data;
    const m = d.match;
    const setMatch = (mut: (x: MatchSettings) => void) => this.settings.update((x) => mut(x.match));
    clear(this.side);
    this.side.append(
      this.careerCard(),
      h(
        "div",
        { class: "op-card match-card" },
        h("div", { class: "op-title" }, "Match settings"),
        field(
          "Mode",
          segmented<MatchMode>({
            full: true,
            options: [
              { value: "tdm", label: "Team DM" },
              { value: "ffa", label: "Free-for-all" },
            ],
            value: m.mode,
            onChange: (v) => setMatch((x) => (x.mode = v)),
          }),
        ),
        slider({ label: "Bots", min: 1, max: MAX_PLAYERS - 1, step: 1, value: m.botCount, onInput: (v) => setMatch((x) => (x.botCount = v)) }),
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
      ),
    );
  }

  /** Operator profile: rank, level progress and lifetime stats (this browser). */
  private careerCard() {
    const c = loadCareer();
    const lv = levelOf(c.xp);
    const kd = c.deaths > 0 ? (c.kills / c.deaths).toFixed(2) : c.kills.toFixed(2);
    const acc = c.shotsFired > 0 ? `${Math.round((c.shotsHit / c.shotsFired) * 100)}%` : "—";
    const hs = c.kills > 0 ? `${Math.round((c.headshots / c.kills) * 100)}%` : "—";
    const stat = (v: string, l: string) => h("div", { class: "cr-stat" }, h("b", null, v), h("span", null, l));
    return h(
      "div",
      { class: "op-card career-card" },
      h(
        "div",
        { class: "cr-head" },
        h("div", { class: `cr-badge t${lv.tier}` }, h("b", null, String(lv.level))),
        h("div", { class: "cr-id" }, h("div", { class: "cr-name" }, this.settings.data.playerName || "Operator"), h("div", { class: "cr-rank" }, lv.rank)),
      ),
      h("div", { class: "cr-xp" }, h("div", { class: "cr-bar" }, h("i", { style: { transform: `scaleX(${lv.progress.toFixed(3)})` } })), h("span", null, `${lv.into} / ${lv.need} XP`)),
      h("div", { class: "cr-grid" }, stat(String(c.matches), "Matches"), stat(String(c.wins), "Wins"), stat(kd, "K/D"), stat(acc, "Accuracy"), stat(String(c.kills), "Kills"), stat(hs, "Headshot")),
    );
  }

  /** Player chip and the Play call-to-action, refreshed on every settings change. */
  private renderStatus() {
    const d = this.settings.data;
    const m = d.match;
    const map = MAPS[m.mapId];
    clear(this.chip);
    this.chip.append(
      h("span", { class: "chip-lv" }, String(levelOf(loadCareer().xp).level)),
      h("span", { class: `chip-dot${m.mode === "tdm" ? " red" : ""}` }),
      h("div", null, h("b", null, d.playerName || "Operator"), h("small", null, m.mode === "tdm" ? TEAM_NAMES[0] : "Free-for-all")),
    );
    clear(this.cta);
    this.cta.append(
      h(
        "button",
        {
          class: "btn primary large deploy-big",
          attrs: { type: "button" },
          onclick: () => this.cb.onDeploy({ ...this.settings.data.match }, this.settings.data.playerName || "Operator"),
        },
        "Play",
      ),
      h("div", { class: "cta-line" }, `${m.mode === "tdm" ? "Team deathmatch" : "Free-for-all"} · ${map?.name ?? m.mapId} · ${m.botCount} bots · first to ${m.killLimit}`),
      h("button", { class: "btn small ghost", attrs: { type: "button" }, onclick: () => this.show("online") }, "Play online"),
    );
  }

  show(s: Section) {
    this.section = s;
    this.onlinePanel?.dispose();
    this.onlinePanel = null;
    for (const [id, b] of this.navButtons) b.classList.toggle("active", id === s);
    // Settings takes the whole screen; the other sections sit beside the operator.
    this.el?.classList.toggle("wide", s === "settings" || s === "loadout");
    this.el?.classList.toggle("no-side", s !== "play");
    clear(this.panel);
    this.panel.style.animation = "none";
    void this.panel.offsetWidth;
    this.panel.style.animation = "";
    if (s === "play") this.panel.append(this.playPanel());
    else if (s === "online") {
      this.onlinePanel = new OnlinePanel(this.settings, this.online, (room) => this.cb.onJoinOnline(room));
      this.panel.append(this.onlinePanel.el);
    } else if (s === "loadout") this.panel.append(this.loadoutPanel());
    else this.panel.append(new SettingsPanel(this.settings, this.input).el);
  }

  private playPanel() {
    const m = this.settings.data.match;
    return h(
      "div",
      { class: "panel" },
      h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Choose map"), h("p", null, "Offline against bots. Each team spawns on its own side of the map.")), h("span", { class: "tag" }, "Offline")),
      h(
        "div",
        { class: "panel-body" },
        h(
          "div",
          { class: "map-picker" },
          ...Object.values(MAPS).map((mp) => {
            const card = h(
              "button",
              {
                class: `map-card plan${mp.id === m.mapId ? " on" : ""}`,
                attrs: { type: "button", "aria-pressed": String(mp.id === m.mapId) },
                onclick: () => {
                  this.settings.update((d) => (d.match.mapId = mp.id));
                  for (const c of Array.from(card.parentElement!.children)) c.classList.toggle("on", c === card);
                  this.cb.onSelectMap?.(mp.id);
                },
              },
              // Rendered preview (public/maps, made by __halogen.mapThumbs); the layout plan is only a fallback.
              h("img", {
                class: "map-shot",
                attrs: { src: `${import.meta.env.BASE_URL}maps/${mp.id}.jpg`, alt: `${mp.name} preview` },
                onerror: (e: Event) => ((e.target as HTMLImageElement).src = mapPlan(mp)),
              }),
              h(
                "div",
                { class: "map-info" },
                h("div", null, h("h3", null, mp.name), h("p", null, mp.tagline)),
                h("div", { class: "map-teams" }, h("i", { class: "red" }), h("i", { class: "blue" }), h("span", null, `${MAX_PLAYERS} players`)),
              ),
              h("span", { class: "map-check" }, "Selected"),
            );
            return card;
          }),
        ),
      ),
    );
  }

  private loadoutPanel() {
    return h(
      "div",
      { class: "panel" },
      h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Loadout"), h("p", null, "Your primary for the next deployment. Swap it any time you respawn."))),
      h(
        "div",
        { class: "panel-body" },
        loadoutPicker(this.settings.data.loadout, (l) => this.settings.update((d) => (d.loadout = l)), {
          get: (id) => this.settings.data.gunFinish[id] ?? "factory",
          set: (id, f) => this.settings.update((d) => (d.gunFinish = { ...d.gunFinish, [id]: f })),
        }),
      ),
    );
  }

  get current() {
    return this.section;
  }

  dispose() {
    this.unsub();
    this.onlinePanel?.dispose();
    this.el.remove();
  }
}
