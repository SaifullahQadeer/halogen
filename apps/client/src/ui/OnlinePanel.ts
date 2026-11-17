import type { Room } from "@colyseus/sdk";
import { MAPS, MAX_PLAYERS, ROOM_LIMITS, type BotDifficulty, type CreateRoomOptions, type JoinOptions } from "@halogen/shared";
import type { Settings } from "../core/Settings";
import { defaultServerUrl, type OnlineService, type RoomListing } from "../net/OnlineService";
import { field, segmented, slider } from "./controls";
import { clear, escapeName, h } from "./dom";

const DIFF_LABEL: Record<BotDifficulty, string> = { easy: "Recruit", normal: "Veteran", hard: "Elite" };

const fmtTime = (s: number) => (s > 0 ? `${Math.round(s / 60)} min` : "No time limit");

/** Lobby: server connection, live arena list, quick play, create & join. */
export class OnlinePanel {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private statusTag: HTMLElement;
  private alerts = h("div", { class: "alerts" });
  private content = h("div");
  private listEl: HTMLElement | null = null;
  private listTitle: HTMLElement | null = null;
  private shown: "none" | "list" | "create" = "none";
  private mode: "list" | "create" = "list";
  private busy = "";
  private joinError = "";
  private unsub: () => void;
  private connectBtn: HTMLButtonElement | null = null;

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
      h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Online"), h("p", null, `Red vs blue team deathmatch · up to ${MAX_PLAYERS} players per arena`)), this.statusTag),
      this.body,
    );
    this.body.append(this.connectionRow(), this.alerts, this.content);
    this.unsub = online.onChange(() => this.render());
    // (Re)subscribe to the live room list whenever the lobby is shown.
    if (!online.subscribed || online.url !== this.serverUrl()) void online.connect(this.serverUrl());
    this.render();
  }

  dispose() {
    this.unsub();
  }

  private serverUrl() {
    return this.settings.data.serverUrl.trim() || defaultServerUrl();
  }

  private joinOptions(): JoinOptions {
    return { name: this.settings.data.playerName, loadout: this.settings.data.loadout };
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

  /** Cheap, incremental render: inputs persist; only the room list refreshes on lobby pushes. */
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
      this.listEl = this.listTitle = null;
      if (want === "list") this.content.append(this.listView());
      if (want === "create") this.content.append(this.createForm());
      this.shown = want;
    }
    if (want === "list") this.refreshList();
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

  private connectionRow() {
    const url = h("input", {
      class: "text-input",
      attrs: { type: "text", value: this.settings.data.serverUrl, placeholder: defaultServerUrl(), spellcheck: "false", "aria-label": "Server address" },
    });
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
          void this.online.connect(this.serverUrl());
        },
      },
      this.online.status === "online" ? "Reconnect" : "Connect",
    );
    url.addEventListener("keydown", (e) => {
      if (e.key === "Enter") connect.click();
    });
    this.connectBtn = connect;
    return h("div", { class: "online-id" }, field("Callsign", name), field("Server", h("div", { class: "input-row" }, url, connect)));
  }

  private listView() {
    const code = h("input", { class: "text-input", attrs: { type: "text", placeholder: "Arena code", spellcheck: "false", "aria-label": "Arena code", maxlength: 24 } });
    const joinCode = () => {
      const id = code.value.trim();
      if (id) void this.run("code", () => this.online.joinById(id, this.joinOptions()));
    };
    code.addEventListener("keydown", (e) => {
      if (e.key === "Enter") joinCode();
    });
    this.listEl = h("div", { class: "room-list" });
    this.listTitle = h("p", { class: "section-title" });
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
      this.listTitle,
      this.listEl,
    );
  }

  private roomRow(r: RoomListing) {
    const m = r.meta;
    const full = r.clients >= r.maxClients || r.locked;
    const key = `room:${r.roomId}`;
    return h(
      "div",
      { class: "room-row" },
      h(
        "div",
        { class: "room-info" },
        h("div", { class: "room-name" }, m?.roomName ?? "Arena", m?.phase === "ended" ? h("span", { class: "tag" }, "Intermission") : h("span", { class: "tag teal" }, "Live")),
        h("div", { class: "room-sub" }, m ? `${m.mapId.toUpperCase()} · First to ${m.killLimit} · ${fmtTime(m.timeLimit)} · ${DIFF_LABEL[m.botDifficulty]} bots` : r.roomId),
      ),
      h("div", { class: "room-count" }, h("b", null, `${r.clients}/${r.maxClients}`), h("span", null, m && m.bots > 0 ? `+${m.bots} bots` : "players")),
      h(
        "button",
        { class: "btn small", attrs: { type: "button", disabled: full || !!this.busy }, onclick: () => void this.run(key, () => this.online.joinById(r.roomId, this.joinOptions())) },
        full ? "Full" : this.busy === key ? "Joining…" : "Join",
      ),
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
      field("Arena name", name),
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
          { class: "btn primary", attrs: { type: "button", disabled: !!this.busy }, onclick: () => void this.run("create", () => this.online.create({ ...o, roomName: o.roomName.trim() }, this.joinOptions())) },
          this.busy === "create" ? "Creating…" : "Create & join",
        ),
      ),
    );
  }
}
