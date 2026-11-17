import { PRIMARY_WEAPONS, WEAPONS, type Loadout, type WeaponId } from "@halogen/shared";
import { h } from "./dom";

const STAT_LABELS: [keyof (typeof WEAPONS)["vanta"]["stats"], string][] = [
  ["damage", "Damage"],
  ["rate", "Fire rate"],
  ["range", "Range"],
  ["control", "Control"],
  ["mobility", "Mobility"],
];

/** Primary weapon selection cards + fixed sidearm line. */
export const loadoutPicker = (current: Loadout, onChange: (l: Loadout) => void) => {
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
        },
      },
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
      h("div", null, h("div", { class: "w-role", style: "font-size:11px;letter-spacing:.14em;color:var(--muted);text-transform:uppercase;font-weight:600" }, sec.role), h("div", { class: "display", style: "font-size:17px;font-weight:600" }, sec.name)),
      h("span", { class: "tag teal" }, "Standard issue"),
    ),
  );
};
