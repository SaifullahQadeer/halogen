import { PLAYER, PRIMARY_WEAPONS, SECONDARY_WEAPONS, WEAPONS, type WeaponDef, type WeaponId } from "@halogen/shared";
import type { Settings } from "../core/Settings";
import { FINISHES } from "../render/GunFinish";
import { GunLibrary } from "../render/GunAssets";
import { gunThumb } from "../render/GunThumbs";
import { GunViewer } from "../render/GunViewer";
import { clear, h } from "./dom";

const MAX_MAG = 50;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const deg = (r: number) => (r * 180) / Math.PI;

interface StatRow {
  label: string;
  /** What the number means, in plain words. */
  hint: string;
  value: string;
  /** 0..1, higher is better. */
  bar: number;
}

/** The numbers behind a gun, labelled so they can be read without knowing the game. */
const statRows = (w: WeaponDef): StatRow[] => {
  const rpm = Math.round(60 / w.fireInterval);
  const perShot = w.pellets > 1 ? `${w.damage} × ${w.pellets}` : `${w.damage}`;
  const ads = deg(w.spread.ads);
  return [
    { label: "Damage", hint: w.pellets > 1 ? `${w.pellets} pellets, ${w.damage} each, per shot` : "per bullet (head shots hit harder)", value: perShot, bar: w.stats.damage },
    { label: "Fire rate", hint: "shots per minute", value: `${rpm} rpm`, bar: w.stats.rate },
    { label: "Range", hint: "full damage up to, fading out by", value: `${w.falloffStart}–${w.falloffEnd} m`, bar: w.stats.range },
    { label: "Accuracy", hint: "how tight shots land (lower angle = tighter)", value: `hip ${deg(w.spread.hip).toFixed(1)}° · aimed ${ads < 0.005 ? "0" : ads.toFixed(2)}°`, bar: w.stats.control },
    { label: "Mobility", hint: "movement speed while holding it", value: `${Math.round(w.moveSpeedScale * 100)}%`, bar: w.stats.mobility },
    { label: "Magazine", hint: "rounds before you reload", value: `${w.magSize} rounds`, bar: clamp01(w.magSize / MAX_MAG) },
    { label: "Reload", hint: "time to fully reload", value: `${w.reloadTime.toFixed(1)} s`, bar: clamp01(1.25 - w.reloadTime / 3.2) },
  ];
};

const MODE_NAMES = { auto: "Full-auto", burst: "Burst", semi: "Semi-auto" } as const;

/** Shots to kill a full-health player: body and head, at point-blank range. */
const killShots = (w: WeaponDef) => {
  const perShot = w.damage * w.pellets;
  return { body: Math.ceil(PLAYER.maxHealth / perShot), head: Math.ceil(PLAYER.maxHealth / (perShot * w.headMultiplier)) };
};

/**
 * The Loadout page: guns on the left (big guns, then small guns), the selected gun big in the
 * middle (drag to turn it, scroll to zoom), its labelled stats on the right.
 *  - Clicking a gun only shows it. "Equip" puts it in your loadout; "Show in lobby" puts it in
 *    the operator's hands on the home screen (it can differ from what you carry).
 *  - A finish is a preview until "Save finish"; leaving the page drops unsaved previews.
 * `dispose` stops the 3D viewer.
 */
export const loadoutPage = (settings: Settings) => {
  let viewing: WeaponId = settings.data.loadout.primary;
  const viewer = new GunViewer();
  /** Finishes picked but not saved yet (preview only). */
  const pending = new Map<WeaponId, string>();
  const saved = (id: WeaponId) => settings.data.gunFinish[id] ?? "factory";
  const shown = (id: WeaponId) => pending.get(id) ?? saved(id);
  const slotOf = (id: WeaponId): "primary" | "secondary" => (WEAPONS[id].slot === 0 ? "primary" : "secondary");
  const lobbyGun = () => settings.data.lobbyGun || settings.data.loadout.primary;
  const thumbOf = (id: WeaponId, finish: string) => {
    for (const img of document.querySelectorAll<HTMLImageElement>(`img.w-shot[data-weapon="${id}"]`)) void gunThumb(id, finish).then((src) => src && (img.src = src));
  };

  // ── Left: the guns ──
  const rows = new Map<WeaponId, HTMLButtonElement>();
  const list = h("aside", { class: "lp-list" });
  const group = (title: string, hint: string, ids: WeaponId[]) => {
    list.append(h("div", { class: "lp-group" }, h("b", null, title), h("small", null, hint)));
    for (const id of ids) {
      const w = WEAPONS[id];
      const img = h("img", { class: "w-shot", attrs: { alt: "", draggable: "false", "data-weapon": id } });
      void gunThumb(id, saved(id)).then((src) => (src ? (img.src = src) : img.remove()));
      const row = h(
        "button",
        { class: "lp-row", attrs: { type: "button" }, onclick: () => view(id) },
        h("span", { class: "lp-thumb" }, img),
        h("span", { class: "lp-name" }, h("b", null, w.name), h("small", null, w.role)),
        h("span", { class: "lp-tags" }, h("span", { class: "lp-eq" }, "Equipped"), h("span", { class: "lp-lobby" }, "In lobby"), h("span", { class: "lp-unsaved" }, "Unsaved")),
      );
      rows.set(id, row);
      list.append(row);
    }
  };
  group("Big guns", "Primary slot", PRIMARY_WEAPONS);
  group("Small guns", "Sidearm slot", SECONDARY_WEAPONS);

  // ── Centre: the big gun, finish, actions ──
  const kind = h("span", { class: "lp-kind" });
  const title = h("h2", { class: "lp-title" });
  const sub = h("p", { class: "lp-sub" });
  const swatches = h("div", { class: "lp-swatches" });
  for (const f of FINISHES) {
    const b = h(
      "button",
      {
        class: `fin-swatch fin-${f.id}`,
        style: `--fin:${f.color}`,
        attrs: { type: "button", title: f.name, "aria-label": `${f.name} finish` },
        onclick: () => {
          if (f.id === saved(viewing)) pending.delete(viewing);
          else pending.set(viewing, f.id);
          GunLibrary.previewFinish(viewing, shown(viewing));
          refresh();
        },
      },
      h("i", { class: "fin-chip" }),
      h("span", null, f.name),
    );
    b.dataset.id = f.id;
    swatches.append(b);
  }
  const equipBtn = h("button", { class: "btn", attrs: { type: "button" }, onclick: () => settings.update((d) => (d.loadout = { ...d.loadout, [slotOf(viewing)]: viewing })) });
  const lobbyBtn = h("button", { class: "btn", attrs: { type: "button" }, onclick: () => settings.update((d) => (d.lobbyGun = viewing)) });
  const saveBtn = h("button", {
    class: "btn primary",
    attrs: { type: "button" },
    onclick: () => {
      const id = viewing;
      const f = pending.get(id);
      if (!f) return;
      pending.delete(id);
      settings.update((d) => (d.gunFinish = { ...d.gunFinish, [id]: f }));
      thumbOf(id, f);
    },
  });
  saveBtn.textContent = "Save finish";
  const undoBtn = h("button", {
    class: "btn",
    attrs: { type: "button" },
    onclick: () => {
      pending.delete(viewing);
      GunLibrary.previewFinish(viewing, saved(viewing));
      refresh();
    },
  });
  undoBtn.textContent = "Undo";
  const actions = h("div", { class: "lp-actions" }, saveBtn, undoBtn, equipBtn, lobbyBtn);
  const summary = h("div", { class: "lp-equipped" });
  const stage = h(
    "section",
    { class: "lp-stage" },
    h("div", { class: "lp-head" }, kind, title, sub),
    viewer.el,
    h("div", { class: "lp-hint" }, "Drag to turn · scroll to zoom · double-click to reset"),
    h("div", { class: "lp-finish" }, h("span", { class: "lp-label" }, "Finish"), swatches),
    actions,
    summary,
  );

  // ── Right: labelled stats ──
  const statsBody = h("div", { class: "lp-stat-list" });
  const stats = h("aside", { class: "lp-stats" }, h("div", { class: "lp-stats-head" }, h("b", null, "Gun stats"), h("small", null, "Bars compare guns; the numbers are the real values.")), statsBody);

  /** Everything that depends on settings or pending finishes: tags, buttons, summary. */
  const refresh = () => {
    const lo = settings.data.loadout;
    const lobby = lobbyGun();
    for (const [rid, r] of rows) {
      r.classList.toggle("on", rid === viewing);
      r.classList.toggle("equipped", rid === lo.primary || rid === lo.secondary);
      r.classList.toggle("inlobby", rid === lobby);
      r.classList.toggle("unsaved", pending.has(rid));
    }
    const cur = shown(viewing);
    for (const b of swatches.children) b.classList.toggle("on", (b as HTMLElement).dataset.id === cur);
    const dirty = pending.has(viewing);
    saveBtn.style.display = undoBtn.style.display = dirty ? "" : "none";
    const isEquipped = lo[slotOf(viewing)] === viewing;
    equipBtn.textContent = isEquipped ? "Equipped ✓" : WEAPONS[viewing].slot === 0 ? "Equip as big gun" : "Equip as small gun";
    equipBtn.toggleAttribute("disabled", isEquipped);
    const isLobby = lobby === viewing;
    lobbyBtn.textContent = isLobby ? "Shown in lobby ✓" : "Show in lobby";
    lobbyBtn.toggleAttribute("disabled", isLobby);
    clear(summary);
    summary.append(
      h("span", { class: "lp-eq-chip" }, h("small", null, "Big gun"), h("b", null, WEAPONS[lo.primary].name)),
      h("span", { class: "lp-eq-chip" }, h("small", null, "Small gun"), h("b", null, WEAPONS[lo.secondary].name)),
      h("span", { class: "lp-eq-chip" }, h("small", null, "In lobby"), h("b", null, WEAPONS[lobby].name)),
    );
  };

  const view = (id: WeaponId) => {
    viewing = id;
    const w = WEAPONS[id];
    kind.textContent = w.slot === 0 ? "Big gun · primary" : "Small gun · sidearm";
    title.textContent = w.name;
    sub.textContent = w.role;
    viewer.show(id);
    GunLibrary.previewFinish(id, shown(id));
    clear(statsBody);
    for (const r of statRows(w)) {
      statsBody.append(
        h(
          "div",
          { class: "lp-stat" },
          h("div", { class: "lp-stat-top" }, h("span", { class: "lp-stat-label" }, r.label), h("span", { class: "lp-stat-value" }, r.value)),
          h("div", { class: "lp-stat-bar" }, h("i", { style: { width: `${Math.round(r.bar * 100)}%` } })),
          h("small", null, r.hint),
        ),
      );
    }
    const k = killShots(w);
    statsBody.append(
      h(
        "div",
        { class: "lp-chips" },
        h("div", { class: "lp-chip" }, h("small", null, "Kills a player in"), h("b", null, `${k.body} body shot${k.body === 1 ? "" : "s"}`), h("small", null, `or ${k.head} to the head (point blank)`)),
        h("div", { class: "lp-chip" }, h("small", null, "Fire modes"), h("b", null, w.fireModes.map((m) => MODE_NAMES[m]).join(" · ")), h("small", null, w.fireModes.length > 1 ? "Switch in game with B" : "One mode")),
      ),
    );
    refresh();
  };
  // Any settings change (equip, save, lobby gun) re-applies the unsaved previews on top of the saved finishes.
  const unsub = settings.onChange(() => {
    for (const [id, f] of pending) GunLibrary.previewFinish(id, f);
    refresh();
  });
  view(viewing);

  const el = h("div", { class: "loadout-page" }, list, stage, stats);
  return {
    el,
    dispose: () => {
      unsub();
      viewer.dispose();
      // Unsaved finishes are dropped: back to what is saved.
      pending.clear();
      GunLibrary.applyFinishes(settings.data.gunFinish);
    },
  };
};
