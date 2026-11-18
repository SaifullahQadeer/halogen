import type { Room } from "@colyseus/sdk";
import { MAPS, MAX_PLAYERS, ROOM_LIMITS, TEAM_COLORS, teamIndex, type BotDifficulty, type CreateRoomOptions, type JoinOptions, type MatchMode, type RoomMember } from "@halogen/shared";
import type { Settings } from "../core/Settings";
import { defaultServerUrl, detectServerUrl, normalizeServerUrl, type OnlineService, type RoomListing } from "../net/OnlineService";
import { field, segmented, slider } from "./controls";
import { clear, escapeName, h, hex } from "./dom";
import { TEAM_SIDES } from "./MatchLobby";
import { copyRow, displayUrl, shareUrls } from "./share";

const DIFF_LABEL: Record<BotDifficulty, string> = { easy: "Recruit", normal: "Veteran", hard: "Elite" };

const fmtTime = (s: number) => (s > 0 ? `${Math.round(s / 60)} min` : "No time limit");

const mapName = (id: string) => MAPS[id]?.name ?? id.toUpperCase();

/** How long a newly appeared player stays highlighted (matches the CSS animation). */
const FRESH_MS = 2400;

interface Person {
  /** Stable per name (a player moving from the menus into a match is not "new"). */
  key: string;
  name: string;
  status: string;
  color: number | null;
  you: boolean;
  /** Anonymous head count (a room that publishes no member list). */
  count?: number;
}

/** Lobby: server connection, network address, who's online, live arena list, quick play, create & join. */
export class OnlinePanel {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private statusTag: HTMLElement;
  private alerts = h("div", { class: "alerts" });
  private content = h("div");
  private listEl: HTMLElement | null = null;
  private listTitle: HTMLElement | null = null;
  private netEl: HTMLElement | null = null;
  private netKey = "";
  private peopleEl: HTMLElement | null = null;
  private peopleTitle: HTMLElement | null = null;
  private shown: "none" | "list" | "create" = "none";
  private mode: "list" | "create" = "list";
  private busy = "";
  private joinError = "";
  private unsub: () => void;
  private connectBtn: HTMLButtonElement | null = null;
  private urlInput: HTMLInputElement | null = null;
  private disposed = false;
  /** Player key → first seen (ms); 0 = present when the list first filled (no highlight). */
  private seen = new Map<string, number>();
  private seedUntil = 0;

  constructor(
    private readonly settings: Settings,
    private readonly online: OnlineService,
    private readonly onJoined: (room: Room) => void,
  ) {
    this.statusTag = h("span", { class: "tag" });
    this.body = h("div", { class: "panel-body" });
    this.el = h(
      "div",
      { class: "panel" },
      h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Online"), h("p", null, `Team A vs Team B or free-for-all · up to ${MAX_PLAYERS} players per arena`)), this.statusTag),
      this.body,
    );
    this.body.append(this.connectionRow(), this.alerts, this.content);
    this.unsub = online.onChange(() => this.render());
    void this.autoConnect();
    this.render();
  }

  dispose() {
    this.disposed = true;
    this.unsub();
  }

  /** (Re)subscribe to the live room list whenever the lobby is shown. */
  private async autoConnect() {
    const target = normalizeServerUrl(this.settings.data.serverUrl) || (await detectServerUrl());
    if (this.disposed) return;
    if (this.urlInput) this.urlInput.placeholder = defaultServerUrl();
    const o = this.online;
    if (o.url === target && (o.subscribed || o.status === "connecting")) return;
    void o.connect(target);
  }

  private serverUrl() {
    return normalizeServerUrl(this.settings.data.serverUrl) || defaultServerUrl();
  }

  /**
   * `pickTeam`: joined from a room card or arena code; if that match is already
   * running, land on its team-pick screen instead of spawning (Quick play leaves it off).
   */
  private joinOptions(pickTeam = false): JoinOptions {
    const o: JoinOptions = { name: this.settings.data.playerName, loadout: this.settings.data.loadout };
    if (pickTeam) o.pickTeam = true;
    return o;
  }

  private async run(label: string, fn: () => Promise<Room>) {
    if (this.busy) return;
    this.busy = label;
    this.joinError = "";
    this.render();
    this.shown = "none"; // rebuild buttons with busy labels
    this.render();
    try {
      const room = await fn();
      this.busy = "";
      this.onJoined(room);
    } catch (err) {
      this.busy = "";
      this.joinError = err instanceof Error ? err.message : String(err);
      this.shown = "none";
      this.render();
    }
  }

  /** Cheap, incremental render: inputs persist; only the lists refresh on lobby pushes. */
  private render() {
    const o = this.online;
    const statusText = { idle: "Offline", connecting: "Connecting…", online: "Connected", error: "Offline" }[o.status];
    if (this.connectBtn) {
      this.connectBtn.textContent = o.status === "online" ? "Reconnect" : o.status === "connecting" ? "Connecting…" : "Connect";
      this.connectBtn.disabled = o.status === "connecting";
    }
    this.statusTag.textContent = statusText;
    this.statusTag.className = `tag${o.status === "online" ? " teal" : ""}`;
    clear(this.alerts);
    if (o.status === "error") this.alerts.append(h("div", { class: "alert" }, o.error));
    if (this.joinError) this.alerts.append(h("div", { class: "alert" }, this.joinError));
    const want = o.status === "online" ? this.mode : "none";
    if (want !== this.shown) {
      clear(this.content);
      this.listEl = this.listTitle = this.netEl = this.peopleEl = this.peopleTitle = null;
      this.netKey = "";
      if (want === "list") this.content.append(this.listView());
      if (want === "create") this.content.append(this.createForm());
      this.shown = want;
    }
    if (want === "list") {
      this.refreshNetwork();
      this.refreshPeople();
      this.refreshList();
    }
  }

  private refreshList() {
    if (!this.listEl || !this.listTitle) return;
    const rooms = [...this.online.rooms.values()].sort((a, b) => b.clients - a.clients);
    this.listTitle.textContent = `Open arenas · ${rooms.length}`;
    clear(this.listEl);
    if (rooms.length === 0) {
      this.listEl.append(h("div", { class: "empty" }, h("b", null, "No arenas running"), h("span", null, "Quick play starts one, or create your own.")));
    }
    for (const r of rooms) this.listEl.append(this.roomRow(r));
  }

  // ── Play on your network ────────────────────────────────────────────

  private refreshNetwork() {
    if (!this.netEl) return;
    const share = shareUrls(this.online.info);
    const info = this.online.info;
    const key = JSON.stringify([share, info?.name]);
    if (key === this.netKey) return; // keep "Copied" feedback and selections across lobby pushes
    this.netKey = key;
    clear(this.netEl);
    this.netEl.append(h("h3", null, "Play on your network"));
    if (!share) {
      this.netEl.append(
        h("p", { class: "hint" }, `Friends on the same Wi-Fi open http://<this PC's IPv4 address>:${location.port || "80"} (run ipconfig to find it). This server doesn't report its network address.`),
      );
      return;
    }
    for (const u of share.urls) this.netEl.append(copyRow(displayUrl(u), "Network address"));
    this.netEl.append(
      h(
        "p",
        { class: "hint" },
        "Friends on the same Wi-Fi open this address in their browser",
        info?.name ? ` · hosted on ${info.name}` : "",
        ".",
        share.devHint ? " (Dev server: start Vite with --host so other machines can reach it.)" : "",
      ),
    );
  }

  // ── Players online ──────────────────────────────────────────────────

  private people(): Person[] {
    const o = this.online;
    const out: Person[] = [];
    const counts = new Map<string, number>();
    const keyFor = (name: string) => {
      const n = (counts.get(name) ?? 0) + 1;
      counts.set(name, n);
      return `${name}#${n}`;
    };
    const lobby = [...o.presence].sort((a, b) => (a.id === o.selfId ? -1 : b.id === o.selfId ? 1 : a.since - b.since));
    for (const p of lobby) out.push({ key: keyFor(p.name), name: p.name, status: "In menu", color: null, you: p.id === o.selfId });
    const rooms = [...o.rooms.values()].sort((a, b) => b.clients - a.clients);
    for (const r of rooms) {
      const m = r.meta;
      const where = `${m?.phase === "waiting" ? "In lobby" : "In match"} · ${m?.roomName ?? "Arena"} · ${m ? mapName(m.mapId) : r.roomId}`;
      if (m?.members?.length) {
        for (const mem of m.members) out.push({ key: keyFor(mem.name), name: mem.name, status: where, color: mem.color, you: false });
      } else if (r.clients > 0) {
        out.push({ key: `room:${r.roomId}`, name: `${r.clients} player${r.clients === 1 ? "" : "s"}`, status: where, color: null, you: false, count: r.clients });
      }
    }
    return out;
  }

  private refreshPeople() {
    if (!this.peopleEl || !this.peopleTitle) return;
    const list = this.people();
    const total = list.reduce((n, p) => n + (p.count ?? 1), 0);
    this.peopleTitle.textContent = `Players online (${total})`;
    const now = performance.now();
    // Whoever is already there when the lists first arrive is not "new".
    if (this.seedUntil === 0) this.seedUntil = now + 1500;
    const seeding = now < this.seedUntil;
    const present = new Set<string>();
    clear(this.peopleEl);
    for (const p of list) {
      present.add(p.key);
      if (!this.seen.has(p.key)) this.seen.set(p.key, seeding ? 0 : now);
      const since = this.seen.get(p.key)!;
      const age = since > 0 ? now - since : FRESH_MS;
      const row = h(
        "div",
        { class: `person${p.you ? " you" : ""}${age < FRESH_MS ? " fresh" : ""}` },
        h("span", { class: `person-dot${p.color === null ? " idle" : ""}`, style: p.color === null ? undefined : `--c:${hex(p.color)}` }),
        h("div", { class: "person-info" }, h("b", null, p.name, p.you ? h("small", null, " (you)") : null), h("span", null, p.status)),
      );
      // Rebuilt rows keep their place in the highlight fade instead of restarting it.
      if (age < FRESH_MS) row.style.animationDelay = `-${Math.round(age)}ms`;
      this.peopleEl.append(row);
    }
    if (list.length === 0) this.peopleEl.append(h("div", { class: "person-empty" }, "Nobody else yet."));
    for (const k of [...this.seen.keys()]) if (!present.has(k)) this.seen.delete(k);
  }

  private connectionRow() {
    const url = h("input", {
      class: "text-input",
      attrs: { type: "text", value: this.settings.data.serverUrl, placeholder: defaultServerUrl(), spellcheck: "false", "aria-label": "Server address" },
    });
    this.urlInput = url;
    const name = h("input", {
      class: "text-input",
      attrs: { type: "text", maxlength: 16, value: this.settings.data.playerName, spellcheck: "false", "aria-label": "Callsign" },
    });
    name.addEventListener("input", () => this.settings.update((d) => (d.playerName = escapeName(name.value) || "Operator")));
    const connect = h(
      "button",
      {
        class: "btn",
        attrs: { type: "button", disabled: this.online.status === "connecting" },
        onclick: () => {
          this.settings.update((d) => (d.serverUrl = url.value.trim()));
          void this.online.connect(this.settings.data.serverUrl);
        },
      },
      this.online.status === "online" ? "Reconnect" : "Connect",
    );
    url.addEventListener("keydown", (e) => {
      if (e.key === "Enter") connect.click();
    });
    this.connectBtn = connect;
    return h(
      "div",
      { class: "online-id" },
      field("Callsign", name),
      field("Server", h("div", { class: "input-row" }, url, connect), "Leave empty to use the machine this page came from."),
    );
  }

  private listView() {
    const code = h("input", { class: "text-input", attrs: { type: "text", placeholder: "Arena code", spellcheck: "false", "aria-label": "Arena code", maxlength: 24 } });
    const joinCode = () => {
      const id = code.value.trim();
      if (id) void this.run("code", () => this.online.joinById(id, this.joinOptions(true)));
    };
    code.addEventListener("keydown", (e) => {
      if (e.key === "Enter") joinCode();
    });
    this.listEl = h("div", { class: "room-list" });
    this.listTitle = h("p", { class: "section-title" });
    this.netEl = h("div", { class: "set-card net-card" });
    this.peopleTitle = h("h3");
    this.peopleEl = h("div", { class: "people-list" });
    const busyLabel = (key: string, label: string) => (this.busy === key ? "Joining…" : label);
    return h(
      "div",
      { style: "display:flex;flex-direction:column;gap:16px" },
      h(
        "div",
        { class: "actions-row" },
        h("button", { class: "btn primary", attrs: { type: "button", disabled: !!this.busy }, onclick: () => void this.run("quick", () => this.online.quickPlay(this.joinOptions())) }, busyLabel("quick", "Quick play")),
        h(
          "button",
          {
            class: "btn",
            attrs: { type: "button", disabled: !!this.busy },
            onclick: () => {
              this.mode = "create";
              this.joinError = "";
              this.render();
            },
          },
          "Create arena",
        ),
        h("div", { class: "input-row grow" }, code, h("button", { class: "btn", attrs: { type: "button", disabled: !!this.busy }, onclick: joinCode }, busyLabel("code", "Join"))),
      ),
      this.netEl,
      h("div", { class: "set-card people-card" }, this.peopleTitle, this.peopleEl),
      this.listTitle,
      this.listEl,
    );
  }

  private roomRow(r: RoomListing) {
    const m = r.meta;
    const full = r.clients >= r.maxClients || r.locked;
    const key = `room:${r.roomId}`;
    const members = m?.members ?? [];
    const waiting = m?.phase === "waiting";
    // A running team match lands on its team-pick screen (pickTeam): say so on the button.
    const joinLabel = waiting ? "Join lobby" : m && m.mode !== "ffa" ? "Pick team" : "Join";
    const status = waiting
      ? h("span", { class: "tag lobby" }, "Lobby · waiting for host")
      : m?.phase === "ended"
        ? h("span", { class: "tag" }, "Intermission")
        : h("span", { class: "tag teal" }, "In match");
    const sub = m
      ? `${m.mode === "ffa" ? "Free-for-all" : "Team DM"} · ${mapName(m.mapId)} · First to ${m.killLimit} · ${fmtTime(m.timeLimit)}${m.bots > 0 || waiting ? ` · ${DIFF_LABEL[m.botDifficulty]} bots` : ""}`
      : r.roomId;
    return h(
      "div",
      { class: `room-row${waiting ? " waiting" : ""}` },
      h(
        "div",
        { class: "room-info" },
        h("div", { class: "room-name" }, h("span", { class: "room-title" }, m?.roomName ?? "Arena"), status),
        h("div", { class: "room-sub" }, sub),
        m?.hostName ? h("div", { class: "room-host" }, "Host ", h("b", null, m.hostName)) : null,
        members.length ? this.memberChips(members, m?.mode !== "ffa") : null,
      ),
      h("div", { class: "room-count" }, h("b", null, `${r.clients}/${r.maxClients}`), h("span", null, m && m.bots > 0 ? `+${m.bots} bots` : "players")),
      h(
        "button",
        { class: `btn small${waiting && !full ? " primary" : ""}`, attrs: { type: "button", disabled: full || !!this.busy }, onclick: () => void this.run(key, () => this.online.joinById(r.roomId, this.joinOptions(true))) },
        full ? "Full" : this.busy === key ? "Joining…" : joinLabel,
      ),
    );
  }

  /** Member chips; in team modes grouped Team A (blue) then Team B (red). */
  private memberChips(members: RoomMember[], teams: boolean) {
    const chip = (mem: RoomMember) => h("span", { class: "member-chip", style: `--c:${hex(mem.color)}`, attrs: { title: mem.name } }, mem.name);
    if (!teams) return h("div", { class: "room-members" }, members.map(chip));
    const groups = TEAM_SIDES.map((side) => ({ side, list: members.filter((x) => teamIndex(x.color) === side.team) }));
    const other = members.filter((x) => teamIndex(x.color) < 0);
    return h(
      "div",
      { class: "room-members teams" },
      groups
        .filter((g) => g.list.length)
        .map((g) => h("div", { class: "room-team", style: `--c:${hex(TEAM_COLORS[g.side.team])}` }, h("span", { class: "room-team-label" }, g.side.short), g.list.map(chip))),
      other.length ? h("div", { class: "room-team" }, other.map(chip)) : null,
    );
  }

  private createForm() {
    const o = { ...this.settings.data.online };
    const set = (mut: (x: CreateRoomOptions) => void) => {
      mut(o);
      this.settings.update((d) => (d.online = { ...o }));
    };
    const name = h("input", { class: "text-input", attrs: { type: "text", maxlength: ROOM_LIMITS.nameMax, value: o.roomName, placeholder: `${this.settings.data.playerName}'s arena`, spellcheck: "false" } });
    name.addEventListener("input", () => set((x) => (x.roomName = name.value.slice(0, ROOM_LIMITS.nameMax))));
    return h(
      "div",
      { style: "display:flex;flex-direction:column;gap:18px" },
      h("p", { class: "section-title" }, "New arena"),
      h("p", { class: "hint", style: "margin:0" }, "Opens a pre-match lobby: friends join and pick Team A or Team B, then you press Start match."),
      field("Arena name", name),
      field(
        "Mode",
        segmented<MatchMode>({
          full: true,
          options: [
            { value: "tdm", label: "Team DM" },
            { value: "ffa", label: "Free-for-all" },
          ],
          value: o.mode === "ffa" ? "ffa" : "tdm",
          onChange: (v) => set((x) => (x.mode = v)),
        }),
      ),
      field(
        "Map",
        segmented<string>({ full: true, options: Object.values(MAPS).map((mp) => ({ value: mp.id, label: mp.name })), value: o.mapId && MAPS[o.mapId] ? o.mapId : "kiln", onChange: (v) => set((x) => (x.mapId = v)) }),
      ),
      h(
        "div",
        { class: "grid-2" },
        slider({ label: "Max players", min: ROOM_LIMITS.minHumans, max: ROOM_LIMITS.maxHumans, step: 1, value: o.maxHumans, onInput: (v) => set((x) => (x.maxHumans = v)) }),
        slider({ label: "Bot fill", min: 0, max: MAX_PLAYERS - 1, step: 1, value: o.botFill, hint: "Bots step aside as humans join", onInput: (v) => set((x) => (x.botFill = v)) }),
        field(
          "Bot difficulty",
          segmented<BotDifficulty>({ full: true, options: (["easy", "normal", "hard"] as const).map((v) => ({ value: v, label: DIFF_LABEL[v] })), value: o.botDifficulty, onChange: (v) => set((x) => (x.botDifficulty = v)) }),
        ),
        field("Kill limit", segmented<number>({ full: true, options: [10, 25, 40].map((v) => ({ value: v, label: String(v) })), value: [10, 25, 40].includes(o.killLimit) ? o.killLimit : 25, onChange: (v) => set((x) => (x.killLimit = v)) })),
        field(
          "Time limit",
          segmented<number>({
            full: true,
            options: [
              { value: 300, label: "5 min" },
              { value: 480, label: "8 min" },
              { value: 720, label: "12 min" },
              { value: 0, label: "None" },
            ],
            value: [300, 480, 720, 0].includes(o.timeLimit) ? o.timeLimit : 480,
            onChange: (v) => set((x) => (x.timeLimit = v)),
          }),
        ),
      ),
      h(
        "div",
        { class: "actions-row end" },
        h(
          "button",
          {
            class: "btn",
            attrs: { type: "button" },
            onclick: () => {
              this.mode = "list";
              this.render();
            },
          },
          "Cancel",
        ),
        h(
          "button",
          { class: "btn primary", attrs: { type: "button", disabled: !!this.busy }, onclick: () => void this.run("create", () => this.online.create({ ...o, roomName: o.roomName.trim(), lobby: true }, this.joinOptions())) },
          this.busy === "create" ? "Creating…" : "Create lobby",
        ),
      ),
    );
  }
}
