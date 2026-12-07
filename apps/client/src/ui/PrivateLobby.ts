import { DEFAULT_RULE_INDEX, isNormalRules, isTeamMode, LOADOUT_WEAPONS, MAPS, MODES, RULE_DEFS, teamIndex, WEAPONS, type MatchMode, type WeaponId } from "@halogen/shared";
import { gunThumb } from "../render/GunThumbs";
import { copyText } from "./share";
import { h } from "./dom";

/** What the private lobby screen shows, read from the waiting group's state. */
export interface PrivateLobbyView {
  meId: string;
  isHost: boolean;
  hostId: string;
  members: { id: string; name: string; color: number; ready: boolean }[];
  mode: MatchMode;
  /** The host turned the bots off: only the people in the group play. */
  noBots: boolean;
  /** Match rules: the chosen option of every rule (see shared rules.ts). */
  rules: number[];
  mapId: string;
  /** The gun you start the match with (change it in the match with 1-5 or the mouse wheel). */
  gun: WeaponId;
  gunFinish: Record<string, string | undefined>;
  /** Seconds, 0 = none. */
  timeLimit: number;
  /** Link friends open to land in this group. */
  link: string;
  meReady: boolean;
  readyCount: number;
  memberCount: number;
  modes: { id: MatchMode; label: string }[];
  /** Players online who are not in a group, for inviting. */
  invitable: { id: string; name: string; sent: boolean }[];
  busy: boolean;
  error: string;
}

export interface PrivateLobbyActions {
  setReady(ready: boolean): void;
  start(): void;
  switchTeam(): void;
  pickMap(id: string): void;
  pickMode(mode: MatchMode): void;
  pickTime(seconds: number): void;
  pickBots(off: boolean): void;
  pickRule(rule: number, option: number): void;
  resetRules(): void;
  pickGun(id: WeaponId): void;
  invite(id: string): void;
  /** Leave this group and join another by its code. */
  joinCode(code: string): void;
  /** Back to the public lobby (leaves the group). */
  goPublic(): void;
  leave(): void;
}

const TIMES = [
  { value: 300, label: "5 min" },
  { value: 480, label: "8 min" },
  { value: 720, label: "12 min" },
  { value: 0, label: "None" },
];


const timeText = (s: number) => (s > 0 ? `${Math.round(s / 60)} min` : "No time limit");

/**
 * The private lobby: the map and mode on top, the two teams as slot cards, and on the right the host's
 * match settings, invites and, pinned to the bottom corner like Home's Play block, Public / Leave / Start.
 * Rebuilt whenever the group's state changes.
 */
export const privateLobby = (v: PrivateLobbyView, act: PrivateLobbyActions): HTMLElement => {
  const map = MAPS[v.mapId] ?? Object.values(MAPS)[0];
  const tdm = isTeamMode(v.mode);
  const host = v.isHost;

  const slot = (m: PrivateLobbyView["members"][number] | null, n: number) => {
    if (!m) return h("div", { class: "pl-slot empty" }, h("span", { class: "pl-n" }, String(n)), h("span", { class: "pl-open" }, "Open slot"));
    const isHost = m.id === v.hostId;
    const status = isHost ? "HOST" : m.ready ? "READY" : "NOT READY";
    return h(
      "div",
      { class: `pl-slot${m.id === v.meId ? " me" : ""}` },
      h("span", { class: "pl-n" }, String(n)),
      h("span", { class: "pl-disc" }, m.name.slice(0, 1).toUpperCase()),
      h("div", { class: "pl-who" }, h("b", null, m.name), h("small", { class: isHost ? "host" : m.ready ? "rdy" : "nrdy" }, status)),
      m.id === v.meId ? h("span", { class: "pl-you" }, "YOU") : null,
    );
  };

  // No fixed number of slots: every member gets a card and one open slot closes the list.
  const column = (name: string, side: "a" | "b" | "ffa", list: PrivateLobbyView["members"]) =>
    h(
      "div",
      { class: `pl-team ${side}` },
      h("div", { class: "pl-team-head" }, h("b", null, name), h("span", null, String(list.length))),
      h("div", { class: "pl-team-list" }, ...list.map((m, i) => slot(m, i + 1)), slot(null, list.length + 1)),
    );
  const teams = tdm
    ? [column("Team A", "a", v.members.filter((m) => teamIndex(m.color) === 1)), column("Team B", "b", v.members.filter((m) => teamIndex(m.color) === 0))]
    : [column("Free for all", "ffa", v.members)];

  // Under the teams: who is ready (the host) or whether you are (a member).
  const status = host
    ? v.memberCount === 0
      ? "No one else is here yet: you can start whenever you like"
      : `${v.readyCount} of ${v.memberCount} ${v.memberCount === 1 ? "member is" : "members are"} ready${v.readyCount < v.memberCount ? ": waiting for the rest" : ": you can start"}`
    : v.meReady
      ? "You are ready: waiting for the host to start"
      : "You are not ready: press Ready when you are set";
  const readyState = host ? (v.readyCount === v.memberCount ? "rdy" : "nrdy") : v.meReady ? "rdy" : "nrdy";

  // Everyone picks their own gun before the match; keys 1-5 and the wheel swap it in the match.
  const guns = LOADOUT_WEAPONS.map((id, i) => {
    const img = h("img", { class: "w-shot", attrs: { alt: "", draggable: "false" } });
    void gunThumb(id, v.gunFinish[id] ?? "factory").then((src) => (src ? (img.src = src) : img.remove()));
    return h(
      "button",
      { class: `ws-tile${id === v.gun ? " on" : ""}`, attrs: { type: "button", "aria-pressed": String(id === v.gun) }, onclick: () => act.pickGun(id) },
      h("span", { class: "ws-key" }, String(i + 1)),
      h("span", { class: "ws-pic" }, img),
      h("b", null, WEAPONS[id].name),
    );
  });

  let copied: ReturnType<typeof setTimeout> | null = null;
  const copy = h("button", {
    class: "pl-btn",
    attrs: { type: "button", title: v.link },
    onclick: async () => {
      const ok = await copyText(v.link);
      copy.textContent = ok ? "Copied" : "Copy failed";
      if (copied) clearTimeout(copied);
      copied = setTimeout(() => (copy.textContent = "Copy Link"), 1600);
    },
  });
  copy.textContent = "Copy Link";

  // The big button: members ready up; the host starts once everyone else is ready.
  let main: HTMLElement;
  if (host) {
    const waiting = v.readyCount < v.memberCount;
    main = h("button", { class: "btn play-big pl-main", attrs: { type: "button", disabled: waiting || v.busy }, onclick: () => act.start() }, waiting ? `Ready ${v.readyCount} / ${v.memberCount}` : "Start");
  } else {
    main = h("button", { class: `btn play-big pl-main${v.meReady ? " on" : ""}`, attrs: { type: "button" }, onclick: () => act.setReady(!v.meReady) }, v.meReady ? "Unready" : "Ready");
  }

  const maps = Object.values(MAPS).map((m) =>
    h(
      "button",
      { class: `pl-map${m.id === v.mapId ? " on" : ""}`, attrs: { type: "button", title: m.name, disabled: !host }, onclick: () => act.pickMap(m.id) },
      h("img", { attrs: { src: `${import.meta.env.BASE_URL}maps/${m.id}.jpg`, alt: m.name } }),
      h("span", null, m.name),
    ),
  );
  const modes = v.modes.map((m) => h("button", { class: `pl-opt${m.id === v.mode ? " on" : ""}`, attrs: { type: "button", disabled: !host }, onclick: () => act.pickMode(m.id) }, m.label));
  const bots = [
    { off: false, label: "Auto" },
    { off: true, label: "None" },
  ].map((b) => h("button", { class: `pl-opt${b.off === v.noBots ? " on" : ""}`, attrs: { type: "button", disabled: !host, title: b.off ? "Only the players in the group, no bots" : "Bots fill the match up to the mode's size" }, onclick: () => act.pickBots(b.off) }, b.label));
  const rules = RULE_DEFS.map((d, i) =>
    h(
      "div",
      { class: "pl-rule" },
      h("span", null, d.label),
      h("div", { class: "pl-rule-opts" }, ...d.options.map((opt, k) => h("button", { class: `pl-opt sm${(v.rules[i] ?? d.normal) === k ? " on" : ""}`, attrs: { type: "button", disabled: !host }, onclick: () => act.pickRule(i, k) }, opt.label))),
    ),
  );
  const times = TIMES.map((t) => h("button", { class: `pl-opt${t.value === v.timeLimit ? " on" : ""}`, attrs: { type: "button", disabled: !host }, onclick: () => act.pickTime(t.value) }, t.label));

  const codeInput = h("input", { class: "pl-code", attrs: { type: "text", placeholder: "Group code", spellcheck: "false", "aria-label": "Group code" } });
  const joinCode = () => {
    const code = codeInput.value.trim();
    if (code) act.joinCode(code);
  };
  codeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinCode();
  });
  const invites = v.invitable.slice(0, 6).map((p) => h("button", { class: "pl-invite", attrs: { type: "button", disabled: p.sent }, onclick: () => act.invite(p.id) }, h("span", null, p.name), h("i", null, p.sent ? "Invited" : "Invite")));

  return h(
    "section",
    { class: "pl", attrs: { "aria-label": "Private lobby" } },
    h(
      "div",
      { class: "pl-main-col" },
      h(
        "div",
        { class: "pl-head" },
        h("img", { class: "pl-thumb", attrs: { src: `${import.meta.env.BASE_URL}maps/${map.id}.jpg`, alt: map.name } }),
        h(
          "div",
          null,
          h("small", null, "Private lobby"),
          h("h1", null, map.name),
          h("div", { class: "pl-chips" }, h("span", null, MODES[v.mode].name), h("span", null, timeText(v.timeLimit)), v.noBots ? h("span", null, "No bots") : null, isNormalRules(v.rules) ? null : h("span", null, "Custom rules"), h("span", null, `${v.members.length} ${v.members.length === 1 ? "player" : "players"}`)),
        ),
      ),
      h("div", { class: `pl-teams${tdm ? "" : " ffa"}` }, ...teams),
      h("div", { class: `pl-status ${readyState}` }, h("i"), h("span", null, status)),
      h("div", { class: "pl-guns" }, h("small", null, "Your gun · swap in the match with 1-5 or the mouse wheel"), h("div", { class: "pl-gun-row" }, ...guns)),
      h(
        "div",
        { class: "pl-tools" },
        h("button", { class: "pl-btn", attrs: { type: "button", disabled: !tdm || v.busy }, onclick: () => act.switchTeam() }, "Switch Teams"),
        h("button", { class: "pl-btn", attrs: { type: "button", disabled: true, title: "Not available yet" } }, "Spectate"),
        copy,
      ),
      v.error ? h("div", { class: "pl-error" }, v.error) : null,
    ),
    h(
      "aside",
      { class: "pl-side" },
      ...(host
        ? [
      h(
        "div",
        { class: "pl-scroll" },
      h(
        "div",
        { class: "pl-card" },
        h("h2", null, "Match settings"),
        h("div", { class: "pl-maps" }, ...maps),
        h("h3", null, "Mode"),
        h("div", { class: "pl-opts" }, ...modes),
        h("h3", null, "Time limit"),
        h("div", { class: "pl-opts" }, ...times),
        h("h3", null, "Bots"),
        h("div", { class: "pl-opts" }, ...bots),
      ),
      h(
        "div",
        { class: "pl-card" },
        h("h2", null, "Match rules"),
        ...rules,
        h("button", { class: "pl-btn pl-reset", attrs: { type: "button", disabled: isNormalRules(v.rules) }, onclick: () => act.resetRules() }, "Reset rules"),
      ),
      h(
        "div",
        { class: "pl-card" },
        h("h2", null, "Invite"),
        ...(invites.length ? invites : [h("p", { class: "pl-hint" }, "No one is in the menu yet. Players show up here once the game has loaded for them: or send them the link with Copy Link.")]),
        h("div", { class: "pl-join" }, codeInput, h("button", { attrs: { type: "button", disabled: v.busy }, onclick: joinCode }, "Join")),
      ),
      ),
        ]
        : []),
      h(
        "div",
        { class: "pl-actions" },
        h(
          "div",
          { class: "pl-exit" },
          h("button", { attrs: { type: "button", title: "Leave this group and go back to the public lobby", disabled: v.busy }, onclick: () => act.goPublic() }, "Public"),
          h("button", { class: "leave", attrs: { type: "button", disabled: v.busy }, onclick: () => act.leave() }, "Leave"),
        ),
        main,
      ),
    ),
  );
};
