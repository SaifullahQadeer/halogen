import { ACTION_LABELS, bindingLabel, type Action, type Settings, type SettingsData } from "../core/Settings";
import type { Input } from "../core/Input";
import { PAD_LAYOUT } from "../core/Gamepad";
import { field, row, segmented, slider, toggle } from "./controls";
import { clear, escapeName, h } from "./dom";
import { buildCrosshair } from "./Crosshair";

type Tab = "gameplay" | "crosshair" | "video" | "audio" | "controls" | "about";
const TABS: { id: Tab; label: string; sub: string }[] = [
  { id: "gameplay", label: "Gameplay", sub: "Aim, input, HUD" },
  { id: "crosshair", label: "Crosshair", sub: "Style and colour" },
  { id: "video", label: "Video", sub: "Quality and resolution" },
  { id: "audio", label: "Audio", sub: "Volume mix" },
  { id: "controls", label: "Controls", sub: "Key bindings" },
  { id: "about", label: "About", sub: "Credits" },
];

/** Third-party models that require attribution (CC-BY 4.0), plus the CC0 sources. Full list: /models/CREDITS.txt. */
const CREDITS: [string, string][] = [
  ["Vanta — “M4 Carbine” by SINNIK", "Sketchfab · CC BY 4.0"],
  ["Breaker — “Stoeger Condor Outback O/U Shotgun” by 8sianDude", "Sketchfab · CC BY 4.0"],
  ["Ravager — “KOMRAD 12 SAIGA 12” by Danya", "Sketchfab · CC BY 4.0"],
  ["Shipping containers — “Freight shipping container - Rusted” by Sousinho", "Sketchfab · CC BY 4.0"],
  ["Crates — “Wooden Boxes” by MaX3Dd", "Sketchfab · CC BY 4.0"],
  ["Lance — “FN SPR A3G” by 8sianDude", "Sketchfab · CC BY 4.0"],
  ["Hornet — “MP5 Submachine Gun” by Rotuma", "Sketchfab · CC BY 4.0"],
  ["MP40 — “MP40 - Final” by Matt Rafferty", "Sketchfab · CC BY 4.0"],
  ["Sting, rocks, drums, trees, backdrop, textures", "Poly Haven · CC0"],
  ["Operator — “S.W.A.T. Operator- 4k Followers Special Remaster” by SpatialNeglect (jeandiz); gloves bobeer, NVGs VassKacsoHunor, helmet Simon Coenen, uniform Bzovius, boots Albin, balaclava Shedmon", "Sketchfab · CC BY 4.0"],
  ["Animations", "Mixamo"],
  ["Gunshots — The Free Firearm Sound Library (Jaszczak, Nelson, Heras, Nanney)", "CC0"],
  ["Reload sounds — zer0_sol, SpringySpringo, LFA, BMacZero (OpenGameArt)", "CC0"],
];

/** A titled group of settings. */
const card = (title: string, ...kids: (HTMLElement | null)[]) => h("section", { class: "set-card" }, h("h3", null, title), ...kids);

const RESET_KEYS: Record<Tab, (keyof SettingsData)[]> = {
  gameplay: ["sensitivity", "sensitivityY", "adsSensitivity", "invertY", "fov", "toggleCrouch", "toggleAds", "toggleSprint", "viewBob","damageNumbers", "tracers", "showFps", "showNetStats", "minimap", "minimapRotate", "aimAssist", "padSensitivity", "padDeadzone"],
  crosshair: ["crosshair"],
  video: ["quality", "qualityAuto", "renderScale", "dynamicResolution", "paintedStyle"],
  audio: ["masterVolume", "sfxVolume", "ambienceVolume"],
  controls: ["bindings"],
  about: [],
};

const CROSSHAIR_COLORS = ["#ffffff", "#3fe0d0", "#ff7a2e", "#5be38f", "#ffe14d", "#ff4dd2", "#ff4d5e"];

/** Full settings UI with live-applied, persisted values. */
export class SettingsPanel {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private tabsEl: HTMLElement;
  private tab: Tab = "gameplay";

  constructor(
    private readonly settings: Settings,
    private readonly input: Input,
    onClose?: () => void,
  ) {
    this.tabsEl = h("div", { class: "set-tabs", attrs: { role: "tablist" } });
    this.body = h("div", { class: "panel-body" });
    const reset = h("button", { class: "btn small", attrs: { type: "button" }, onclick: () => this.resetTab() }, "Reset tab");
    this.el = h(
      "div",
      { class: "panel settings-panel" },
      h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Settings"), h("p", null, "Changes apply instantly and are saved on this device.")), h("div", { style: "display:flex;gap:8px" }, reset, onClose ? h("button", { class: "btn small", attrs: { type: "button" }, onclick: () => onClose() }, "Done") : null)),
      this.tabsEl,
      this.body,
    );
    this.renderTabs();
    this.renderBody();
  }

  private renderTabs() {
    clear(this.tabsEl);
    for (const t of TABS) {
      this.tabsEl.append(
        h(
          "button",
          {
            class: t.id === this.tab ? "on" : "",
            attrs: { type: "button", role: "tab", "aria-selected": t.id === this.tab },
            onclick: () => {
              this.tab = t.id;
              this.renderTabs();
              this.renderBody();
            },
          },
          h("span", null, t.label),
          h("small", null, t.sub),
        ),
      );
    }
  }

  private resetTab() {
    this.settings.resetSection(RESET_KEYS[this.tab]);
    this.renderBody();
  }

  private set(mut: (d: SettingsData) => void) {
    this.settings.update(mut);
  }

  private renderBody() {
    clear(this.body);
    const d = this.settings.data;
    const b = this.body;
    switch (this.tab) {
      case "gameplay": {
        const name = h("input", {
          class: "text-input",
          attrs: { type: "text", maxlength: 16, value: d.playerName, "aria-label": "Callsign", spellcheck: "false" },
        });
        name.addEventListener("input", () => this.set((s) => (s.playerName = escapeName(name.value) || "Operator")));
        // Online server (was on the Online tab): empty = the machine this page came from.
        const server = h("input", {
          class: "text-input",
          attrs: { type: "text", value: d.serverUrl, placeholder: "Automatic (this page's server)", "aria-label": "Game server", spellcheck: "false" },
        });
        server.addEventListener("change", () => this.set((s) => (s.serverUrl = server.value.trim())));
        b.append(
          card(
            "Profile",
            field("Callsign", name, "Shown to other players, in the kill feed and on the scoreboard. Up to 16 characters."),
            field("Game server", server, "Leave empty to use the server this page came from (e.g. a shared game link)."),
          ),
          card(
            "Aim",
          h(
            "div",
            { class: "grid-2" },
            slider({ label: "Mouse sensitivity", min: 0.1, max: 10, step: 0.05, value: d.sensitivity, format: (v) => v.toFixed(2), onInput: (v) => this.set((s) => (s.sensitivity = v)) }),
            slider({ label: "Vertical sensitivity", min: 0.3, max: 2, step: 0.01, value: d.sensitivityY, format: (v) => `${v.toFixed(2)}×`, hint: "Relative to horizontal", onInput: (v) => this.set((s) => (s.sensitivityY = v)) }),
            slider({ label: "ADS sensitivity", min: 0.2, max: 1.5, step: 0.01, value: d.adsSensitivity, format: (v) => `${v.toFixed(2)}×`, onInput: (v) => this.set((s) => (s.adsSensitivity = v)) }),
            slider({ label: "Field of view", min: 70, max: 120, step: 1, value: d.fov, format: (v) => `${v}°`, hint: "Horizontal, at 16:9", onInput: (v) => this.set((s) => (s.fov = v)) }),
          ),
          row("Invert vertical look", toggle(d.invertY, (v) => this.set((s) => (s.invertY = v)), "Invert vertical look")),
          h(
            "div",
            { class: "grid-2" },
            slider({ label: "Controller look speed", min: 0.3, max: 3, step: 0.05, value: d.padSensitivity, format: (v) => `${v.toFixed(2)}×`, hint: "Right stick, at full tilt", onInput: (v) => this.set((s) => (s.padSensitivity = v)) }),
            slider({ label: "Controller dead zone", min: 0.05, max: 0.4, step: 0.01, value: d.padDeadzone, format: (v) => `${Math.round(v * 100)}%`, hint: "Raise it if the view drifts", onInput: (v) => this.set((s) => (s.padDeadzone = v)) }),
          ),
          field(
            "Aim assist",
            segmented({ options: [{ value: 0, label: "Off" }, { value: 1, label: "Low" }, { value: 2, label: "Medium" }], value: d.aimAssist, onChange: (v) => this.set((s) => (s.aimAssist = v)) }),
            "Slows the crosshair slightly while it is over an enemy",
          ),
          ),
          card(
            "Input modes",
          row("Toggle crouch", toggle(d.toggleCrouch, (v) => this.set((s) => (s.toggleCrouch = v)), "Toggle crouch"), "Press once instead of holding"),
          row("Toggle aim", toggle(d.toggleAds, (v) => this.set((s) => (s.toggleAds = v)), "Toggle aim")),
          ),
          card(
            "Comfort & HUD",
          row("View bob", toggle(d.viewBob, (v) => this.set((s) => (s.viewBob = v)), "View bob"), "Weapon & camera movement while running"),
          row("Minimap", toggle(d.minimap, (v) => this.set((s) => (s.minimap = v)), "Minimap"), "Radar with teammates; enemies show briefly when they fire"),
          row("Rotate minimap", toggle(d.minimapRotate, (v) => this.set((s) => (s.minimapRotate = v)), "Rotate minimap"), "Off keeps north up"),
          row("Damage numbers", toggle(d.damageNumbers, (v) => this.set((s) => (s.damageNumbers = v)), "Damage numbers"), "Show the damage dealt where each hit lands"),
          row("Bullet tracers", toggle(d.tracers, (v) => this.set((s) => (s.tracers = v)), "Bullet tracers"), "Glowing streaks on other players' rounds"),
          row("Show FPS counter", toggle(d.showFps, (v) => this.set((s) => (s.showFps = v)), "Show FPS counter")),
          row("Show network stats", toggle(d.showNetStats, (v) => this.set((s) => (s.showNetStats = v)), "Show network stats"), "Online: interpolation delay, prediction corrections, bandwidth"),
          ),
        );
        break;
      }
      case "crosshair": {
        const preview = h("div", { class: "ch-preview" });
        const paint = () => {
          clear(preview);
          preview.append(buildCrosshair(this.settings.data.crosshair, 0));
        };
        const setCh = (mut: (c: SettingsData["crosshair"]) => void) => {
          this.set((s) => mut(s.crosshair));
          paint();
        };
        const swatches = h("div", { class: "swatches" });
        const paintSwatches = () => {
          clear(swatches);
          for (const c of CROSSHAIR_COLORS) {
            swatches.append(
              h("button", {
                class: `swatch${this.settings.data.crosshair.color === c ? " on" : ""}`,
                style: { background: c },
                attrs: { type: "button", "aria-label": `Crosshair colour ${c}` },
                onclick: () => {
                  setCh((ch) => (ch.color = c));
                  paintSwatches();
                },
              }),
            );
          }
        };
        paintSwatches();
        paint();
        b.append(
          h(
            "div",
            { class: "set-split" },
            card("Preview", preview, h("div", { class: "hint" }, "Shown over a mid-grey wall, the hardest background to read against.")),
            card(
              "Shape",
          field("Style", segmented({ options: [{ value: "cross", label: "Cross" }, { value: "dot", label: "Dot" }, { value: "circle", label: "Circle" }], value: d.crosshair.style, onChange: (v) => setCh((c) => (c.style = v)) })),
          field("Colour", swatches),
          h(
            "div",
            { class: "grid-2" },
            slider({ label: "Length", min: 2, max: 16, step: 1, value: d.crosshair.size, format: (v) => `${v}px`, onInput: (v) => setCh((c) => (c.size = v)) }),
            slider({ label: "Gap", min: 0, max: 16, step: 1, value: d.crosshair.gap, format: (v) => `${v}px`, onInput: (v) => setCh((c) => (c.gap = v)) }),
            slider({ label: "Thickness", min: 1, max: 5, step: 1, value: d.crosshair.thickness, format: (v) => `${v}px`, onInput: (v) => setCh((c) => (c.thickness = v)) }),
          ),
          row("Centre dot", toggle(d.crosshair.dot, (v) => setCh((c) => (c.dot = v)), "Centre dot")),
          row("Outline", toggle(d.crosshair.outline, (v) => setCh((c) => (c.outline = v)), "Outline")),
          row("Dynamic spread", toggle(d.crosshair.dynamic, (v) => setCh((c) => (c.dynamic = v)), "Dynamic spread"), "Gap reflects movement and weapon bloom"),
            ),
          ),
        );
        break;
      }
      case "video":
        const presets: { id: SettingsData["quality"]; name: string; desc: string; tag?: string }[] = [
          { id: "low", name: "Performance", desc: "No shadows or post effects. Highest frame rate on laptops and integrated graphics." },
          { id: "medium", name: "Balanced", desc: "Sun shadows, sharpened image, smooth 60 fps on most machines.", tag: "Recommended" },
          { id: "high", name: "Quality", desc: "Soft high-resolution shadows, anti-aliasing and bloom. Needs a dedicated GPU." },
        ];
        const presetRow = h("div", { class: "presets" });
        const paintPresets = () => {
          clear(presetRow);
          for (const p of presets) {
            presetRow.append(
              h(
                "button",
                {
                  class: `preset${this.settings.data.quality === p.id ? " on" : ""}`,
                  attrs: { type: "button", "aria-pressed": String(this.settings.data.quality === p.id) },
                  onclick: () => {
                    this.set((s) => {
                      s.quality = p.id;
                      s.qualityAuto = false;
                    });
                    paintPresets();
                  },
                },
                h("b", null, p.name),
                p.tag ? h("span", { class: "tag teal" }, p.tag) : null,
                h("small", null, p.desc),
              ),
            );
          }
        };
        paintPresets();
        b.append(
          card("Graphics preset", presetRow),
          card(
            "Image",
          row("Painted art style", toggle(d.paintedStyle, (v) => this.set((s) => (s.paintedStyle = v)), "Painted art style"), "Stylised hand-painted look, fastest. Turn off for photo-scanned materials. Applies after reloading the page"),
          row("Dynamic resolution", toggle(d.dynamicResolution, (v) => this.set((s) => (s.dynamicResolution = v)), "Dynamic resolution"), "Lowers the render resolution to hold a smooth 60 fps. If the picture looks soft, pick a lower quality preset rather than turning this off"),
          slider({ label: d.dynamicResolution ? "Max render scale" : "Render scale", min: 0.5, max: 1, step: 0.05, value: d.renderScale, format: (v) => `${Math.round(v * 100)}%`, hint: "Lower for higher frame rate on weaker GPUs", onInput: (v) => this.set((s) => (s.renderScale = v)) }),
          ),
        );
        break;
      case "audio":
        b.append(
          card(
            "Mix",
          slider({ label: "Master volume", min: 0, max: 1, step: 0.01, value: d.masterVolume, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => this.set((s) => (s.masterVolume = v)) }),
          slider({ label: "Effects", min: 0, max: 1, step: 0.01, value: d.sfxVolume, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => this.set((s) => (s.sfxVolume = v)) }),
          slider({ label: "Ambience", min: 0, max: 1, step: 0.01, value: d.ambienceVolume, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => this.set((s) => (s.ambienceVolume = v)) }),
          ),
        );
        break;
      case "controls":
        b.append(
          card("Key bindings", this.bindingsTable(), h("div", { class: "hint" }, "Click a binding, then press a key or mouse button. Esc cancels. Mouse wheel always cycles weapons.")),
          card("Controller", this.padTable(), h("div", { class: "hint" }, "Plug in or pair a controller and press any button. Start pauses; in menus use the D-pad or left stick and A. Look speed and dead zone are under Gameplay › Aim.")),
        );
        break;
      case "about":
        b.append(
          card(
            "Credits",
            ...CREDITS.map(([what, src]) => row(what, h("span", { class: "hint" }, src))),
            h("div", { class: "hint" }, "Models were simplified and re-textured for the game. CC BY 4.0: creativecommons.org/licenses/by/4.0"),
          ),
        );
        break;
    }
  }

  /** Read-only controller layout (standard mapping: Xbox names, PlayStation pads report the same order). */
  private padTable() {
    const grid = h("div", { class: "binds" });
    const byAction = new Map<Action, string[]>();
    for (const m of PAD_LAYOUT) byAction.set(m.action, [...(byAction.get(m.action) ?? []), m.label]);
    const rows: [string, string][] = [["Move", "Left stick"], ["Look", "Right stick"]];
    for (const [a, labels] of byAction) rows.push([ACTION_LABELS[a], labels.join(" / ")]);
    for (const [what, keys] of rows) grid.append(h("div", { class: "bind-row" }, h("span", null, what), h("span", { class: "keycap" }, keys)));
    return grid;
  }

  private bindingsTable() {
    const grid = h("div", { class: "binds" });
    const paint = () => {
      clear(grid);
      const d = this.settings.data.bindings;
      const counts = new Map<string, number>();
      for (const c of Object.values(d)) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
      for (const a of Object.keys(ACTION_LABELS) as Action[]) {
        const code = d[a];
        const btn = h(
          "button",
          {
            class: `keycap${code && (counts.get(code) ?? 0) > 1 ? " conflict" : ""}`,
            attrs: { type: "button", "aria-label": `Rebind ${ACTION_LABELS[a]}` },
            onclick: () => {
              btn.classList.add("listening");
              btn.textContent = "Press…";
              // Arm on the next frame so this click isn't captured.
              setTimeout(() => {
                this.input.captureNext = (newCode) => {
                  if (newCode && newCode !== "Escape") this.settings.update((s) => (s.bindings[a] = newCode));
                  paint();
                };
              }, 0);
            },
          },
          bindingLabel(code),
        );
        grid.append(h("div", { class: "bind-row" }, h("span", null, ACTION_LABELS[a]), btn));
      }
    };
    paint();
    return grid;
  }

  refresh() {
    this.renderBody();
  }
}

