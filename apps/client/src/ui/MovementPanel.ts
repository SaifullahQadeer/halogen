import { MOVE } from "@halogen/shared";
import { MoveTuning, TUNABLES } from "../core/MoveTuning";
import { h } from "./dom";
import { button, row, slider, title, toggle } from "./SettingsPanel";

/** Slide distance at 60 Hz with the sim's slide model (exponential glide, ends on time or below crouch speed). */
const slideDistance = () => {
  let v = Math.max(MOVE.walkSpeed, MOVE.slideSpeed);
  let d = 0;
  const dt = 1 / 60;
  for (let t = 0; t < MOVE.slideDuration && v >= MOVE.crouchSpeed; t += dt) {
    v = Math.max(0, v - MOVE.slideFriction * dt * Math.max(v, 4));
    d += v * dt;
  }
  return d;
};

/** Time from standing to 95 % of run speed, with the sim's friction + acceleration step. */
const timeToSpeed = () => {
  let v = 0;
  const dt = 1 / 60;
  for (let i = 1; i < 600; i++) {
    v = Math.max(0, v - Math.max(v, 2) * MOVE.friction * dt);
    v = Math.min(MOVE.walkSpeed, v + MOVE.groundAccel * dt);
    if (v >= MOVE.walkSpeed * 0.95) return i * dt;
  }
  return 10;
};

/**
 * Pause menu › Movement tuning: sliders for the simulation's movement values, applied live in
 * offline matches, with the numbers to copy into constants.ts once it feels right.
 */
export const movementPanel = (onClose: () => void) => {
  const list = h("div", { class: "ds-list" });
  const facts = h("div", { class: "ds-facts" });
  const paintFacts = () => {
    const jump = (MOVE.jumpVelocity * MOVE.jumpVelocity) / (2 * MOVE.gravity);
    facts.replaceChildren(
      h("span", null, "Jump height ", h("b", null, `${jump.toFixed(2)} m`)),
      h("span", null, "Air time ", h("b", null, `${((2 * MOVE.jumpVelocity) / MOVE.gravity).toFixed(2)} s`)),
      h("span", null, "Slide distance ", h("b", null, `${slideDistance().toFixed(1)} m`)),
      h("span", null, "0 → run speed ", h("b", null, `${timeToSpeed().toFixed(2)} s`)),
    );
  };
  const render = () => {
    const keep = list.scrollTop;
    list.replaceChildren();
    list.append(
      h("div", { class: "ds-note" }, "Changes apply at once in offline matches: resume, try it, come back. Online play keeps the shipped values until these are saved into the game."),
      facts,
    );
    for (const g of TUNABLES) {
      list.append(title(g.title));
      for (const r of g.rows) {
        list.append(
          row(
            `${r.label}:`,
            slider({
              min: r.min,
              max: r.max,
              step: r.step,
              value: MOVE[r.key],
              digits: r.digits,
              onChange: (v) => {
                MoveTuning.set(r.key, v);
                paintFacts();
                // Raising the run speed can lift the acceleration floor: show the value in use.
                if (r.key === "walkSpeed" || r.key === "friction" || r.key === "groundAccel") render();
              },
            }),
          ),
        );
      }
    }
    const copied = h("span", { class: "ds-status" });
    list.append(
      title("Tools"),
      row("Show speed on screen:", toggle(MoveTuning.showSpeed, (v) => (MoveTuning.showSpeed = v))),
      row(
        "Values:",
        h(
          "div",
          { class: "ds-colorpick" },
          copied,
          button("Copy Values", () => {
            void navigator.clipboard?.writeText(MoveTuning.snippet()).then(
              () => (copied.textContent = "Copied"),
              () => (copied.textContent = "Copy failed"),
            );
          }),
        ),
      ),
      row(
        "Everything:",
        button("Reset to Default", () => {
          MoveTuning.reset();
          render();
        }),
      ),
    );
    paintFacts();
    list.scrollTop = keep;
  };
  render();
  return h(
    "div",
    { class: "panel settings-panel ds-settings ds-tuning dialog wide", attrs: { role: "dialog", "aria-label": "Movement tuning" } },
    h("nav", { class: "ds-nav" }, h("button", { class: "on", attrs: { type: "button" } }, "Movement"), h("button", { class: "ds-done", attrs: { type: "button" }, onclick: () => onClose() }, "Done")),
    h("div", { class: "ds-scroll" }, list),
  );
};
