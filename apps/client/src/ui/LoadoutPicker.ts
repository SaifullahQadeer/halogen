import { PRIMARY_WEAPONS, WEAPONS, type Loadout, type WeaponId } from "@halogen/shared";
import { FINISHES } from "../render/GunFinish";
import { gunThumb } from "../render/GunThumbs";
import { h } from "./dom";

const STAT_LABELS: [keyof (typeof WEAPONS)["vanta"]["stats"], string][] = [
  ["damage", "Damage"],
  ["rate", "Fire rate"],
  ["range", "Range"],
  ["control", "Control"],
  ["mobility", "Mobility"],
];

/** Primary weapon selection cards + fixed sidearm line. */
export interface FinishControl {
  get: (id: WeaponId) => string;
  set: (id: WeaponId, finish: string) => void;
}

/** Row of finish swatches for one weapon. */
const finishRow = (id: () => WeaponId, fc: FinishControl, label: () => string) => {
  const name = h("span", { class: "fin-name" });
  const title = h("span", { class: "fin-weapon" });
  const sw = h("div", { class: "fin-swatches" });
  const paint = () => {
    const cur = fc.get(id());
    title.textContent = label();
    name.textContent = FINISHES.find((f) => f.id === cur)?.name ?? "Factory";
    for (const b of sw.children) b.classList.toggle("on", (b as HTMLElement).dataset.id === cur);
  };
  for (const f of FINISHES) {
    const b = h(
      "button",
      {
        class: `fin-swatch fin-${f.id}`,
        style: `--fin:${f.color}`,
        attrs: { type: "button", title: f.name, "aria-label": `${f.name} finish` },
        onclick: () => {
          fc.set(id(), f.id);
          paint();
          // Show the new finish on the weapon's picture(s) too.
          for (const img of document.querySelectorAll<HTMLImageElement>(`img.w-shot[data-weapon="${id()}"]`)) void gunThumb(id(), f.id).then((src) => src && (img.src = src));
        },
      },
      h("i", { class: "fin-chip" }),
      h("span", null, f.name),
    );
    b.dataset.id = f.id;
    sw.append(b);
  }
  paint();
  return { el: h("div", { class: "fin-row" }, h("div", { class: "fin-head" }, title, name), sw), paint };
};

/** Picture of the gun (rendered from its 3D model, in its current finish); removed if unavailable. */
const gunShot = (id: WeaponId, finish?: FinishControl) => {
  const img = h("img", { class: "w-shot", attrs: { alt: "", draggable: "false", "data-weapon": id } });
  void gunThumb(id, finish?.get(id) ?? "factory").then((src) => {
    if (src) img.src = src;
    else img.remove();
  });
  return img;
};

export const loadoutPicker = (current: Loadout, onChange: (l: Loadout) => void, finish?: FinishControl) => {
  let value = { ...current };
  const cards = new Map<WeaponId, HTMLButtonElement>();
  const grid = h("div", { class: "weapons" });
  for (const id of PRIMARY_WEAPONS) {
    const w = WEAPONS[id];
    const card = h(
      "button",
      {
        class: `weapon-card${value.primary === id ? " on" : ""}`,
        attrs: { type: "button", "aria-pressed": value.primary === id },
        onclick: () => {
          value = { ...value, primary: id };
          for (const [cid, c] of cards) {
            c.classList.toggle("on", cid === id);
            c.setAttribute("aria-pressed", String(cid === id));
          }
          onChange(value);
          primaryFinish?.paint();
        },
      },
      h("div", { class: "w-shot-wrap" }, gunShot(id, finish)),
      h("div", null, h("div", { class: "w-role" }, w.role), h("div", { class: "w-name" }, w.name)),
      h(
        "div",
        { style: "display:flex;flex-direction:column;gap:6px" },
        STAT_LABELS.map(([k, label]) =>
          h("div", { class: "stat" }, h("span", null, label), h("div", { class: "stat-bar" }, h("i", { style: { width: `${Math.round(w.stats[k] * 100)}%` } }))),
        ),
      ),
      h("div", { class: "muted", style: "font-size:12px" }, `${w.magSize} rds · ${Math.round(60 / w.fireInterval)} rpm`),
    );
    cards.set(id, card);
    grid.append(card);
  }
  const primaryFinish = finish ? finishRow(() => value.primary, finish, () => WEAPONS[value.primary].name) : null;
  const secondaryFinish = finish ? finishRow(() => value.secondary, finish, () => WEAPONS[value.secondary].name) : null;
  const sec = WEAPONS[value.secondary];
  return h(
    "div",
    { style: "display:flex;flex-direction:column;gap:12px" },
    h("p", { class: "section-title" }, "Primary"),
    grid,
    h("p", { class: "section-title" }, "Sidearm"),
    h(
      "div",
      { class: "secondary-line" },
      h("div", { class: "w-shot-wrap sm" }, gunShot(value.secondary, finish)),
      h("div", { style: "flex:1" }, h("div", { class: "w-role", style: "font-size:11px;letter-spacing:.14em;color:var(--muted);text-transform:uppercase;font-weight:600" }, sec.role), h("div", { class: "display", style: "font-size:17px;font-weight:600" }, sec.name)),
      h("span", { class: "tag teal" }, "Standard issue"),
    ),
    finish ? h("p", { class: "section-title" }, "Finish") : null,
    finish ? h("div", { class: "fin-card" }, primaryFinish!.el, secondaryFinish!.el) : null,
  );
};
