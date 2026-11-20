import { PRIMARY_WEAPONS, SECONDARY_WEAPONS, WEAPONS, type WeaponId } from "@halogen/shared";
import type { Settings } from "../core/Settings";
import { gunThumb } from "../render/GunThumbs";
import { h } from "./dom";

/**
 * "Choose your weapons" window shown when a match is about to start: every gun in one line (big guns,
 * then small guns), picture and name only; the numbers live on the Loadout page. The pick is stored as
 * the loadout. Resolves true on Deploy, false on Cancel. Keys: 1-4 big gun, 5-6 small gun, Enter, Esc.
 */
export const selectWeapon = (host: HTMLElement, settings: Settings, opts: { onMap?: boolean } = {}): Promise<boolean> =>
  new Promise((resolve) => {
    const tiles = new Map<WeaponId, HTMLButtonElement>();
    const slotOf = (id: WeaponId): "primary" | "secondary" => (PRIMARY_WEAPONS.includes(id) ? "primary" : "secondary");
    const order: WeaponId[] = [...PRIMARY_WEAPONS, ...SECONDARY_WEAPONS];
    const paint = () => {
      const lo = settings.data.loadout;
      for (const [id, t] of tiles) {
        const on = lo[slotOf(id)] === id;
        t.classList.toggle("on", on);
        t.setAttribute("aria-pressed", String(on));
      }
    };
    const pick = (id: WeaponId) => {
      settings.update((d) => (d.loadout = { ...d.loadout, [slotOf(id)]: id }));
      paint();
    };
    const tile = (id: WeaponId, n: number) => {
      const img = h("img", { class: "w-shot", attrs: { alt: "", draggable: "false", "data-weapon": id } });
      void gunThumb(id, settings.data.gunFinish[id] ?? "factory").then((src) => (src ? (img.src = src) : img.remove()));
      const t = h("button", { class: "ws-tile", attrs: { type: "button" }, onclick: () => pick(id) }, h("span", { class: "ws-key" }, String(n)), h("span", { class: "ws-pic" }, img), h("b", null, WEAPONS[id].name));
      tiles.set(id, t);
      return t;
    };
    const big = h("div", { class: "ws-group" }, h("p", { class: "section-title" }, "Big guns"), h("div", { class: "ws-line" }, PRIMARY_WEAPONS.map((id) => tile(id, order.indexOf(id) + 1))));
    const small = h("div", { class: "ws-group small" }, h("p", { class: "section-title" }, "Small guns"), h("div", { class: "ws-line" }, SECONDARY_WEAPONS.map((id) => tile(id, order.indexOf(id) + 1))));
    paint();

    const root = h("div", { class: `overlay pick-weapon${opts.onMap ? " on-map" : ""}` });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      window.removeEventListener("keydown", onKey, true);
      root.remove();
      resolve(ok);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") finish(false);
      else if (e.code === "Enter") finish(true);
      else {
        const n = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
        const id = n ? order[Number(n[1]) - 1] : undefined;
        if (!id) return;
        pick(id);
      }
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    root.append(
      h(
        "div",
        { class: "dialog panel wide", attrs: { role: "dialog", "aria-modal": "true", "aria-label": "Choose your weapons" } },
        h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Choose your weapons"), h("p", null, "One big gun and one small gun · keys 1–6 · Enter to deploy"))),
        h("div", { class: "panel-body" }, h("div", { class: "ws-row" }, big, h("i", { class: "ws-divider" }), small)),
        h(
          "div",
          { class: "panel-foot" },
          h("button", { class: "btn", attrs: { type: "button" }, onclick: () => finish(false) }, "Cancel"),
          h("button", { class: "btn primary", attrs: { type: "button" }, onclick: () => finish(true) }, "Deploy"),
        ),
      ),
    );
    host.append(root);
  });
