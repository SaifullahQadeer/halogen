import type { Settings } from "../core/Settings";
import { h } from "./dom";

/** Same rules as the server's callsigns: letters, digits, space and _ - . ; 3-16 characters. */
export const cleanCallsign = (raw: string): string => raw.replace(/[^\p{L}\p{N} _\-.]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16).trim();

/**
 * First visit: ask for the player's name before the menu (as DEADSHOT does for guests). Resolves once a valid
 * name is stored; the name can be changed later in Settings.
 */
export const askName = (host: HTMLElement, settings: Settings): Promise<void> =>
  new Promise((resolve) => {
    const input = h("input", { class: "text-input name-input", attrs: { type: "text", maxlength: "16", placeholder: "Your name", spellcheck: "false", autocomplete: "off", "aria-label": "Your name" } });
    const hint = h("p", { class: "name-hint" }, "3 to 16 letters, numbers, spaces, _ - .");
    const go = h("button", { class: "btn primary", attrs: { type: "button", disabled: true } }, "Continue");
    const root = h(
      "div",
      { class: "overlay name-prompt", attrs: { role: "dialog", "aria-label": "Choose your name" } },
      h("div", { class: "dialog panel" }, h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Choose your name"), h("p", null, "This is how other players see you."))), h("div", { class: "name-body" }, input, hint), h("div", { class: "panel-foot" }, go)),
    );
    const valid = () => cleanCallsign(input.value).length >= 3;
    input.addEventListener("input", () => {
      go.disabled = !valid();
      hint.classList.toggle("bad", input.value.length > 0 && !valid());
    });
    const finish = () => {
      if (!valid()) return;
      const name = cleanCallsign(input.value);
      settings.update((d) => {
        d.playerName = name;
        d.nameSet = true;
      });
      root.remove();
      resolve();
    };
    go.addEventListener("click", finish);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish();
      e.stopPropagation();
    });
    host.append(root);
    input.focus();
  });
