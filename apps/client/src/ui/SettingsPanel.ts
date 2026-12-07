import { bindingLabel, DEFAULT_SETTINGS, type Action, type Settings, type SettingsData } from "../core/Settings";
import type { Input } from "../core/Input";
import { PAD_LAYOUT } from "../core/Gamepad";
import { clear, escapeName, h } from "./dom";
import { buildCrosshair } from "./Crosshair";

/**
 * Settings in DEADSHOT's layout (docs/DEADSHOT-SETTINGS.md): a sidebar that jumps within one
 * scrolling list of sections; each row is a label with its control on the right. Rows for
 * DEADSHOT features HALOGEN does not have are shown disabled.
 */
type SectionId = "general" | "controls" | "keybinds" | "audio" | "video" | "crosshair" | "controller" | "credits";
const SECTIONS: { id: SectionId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "controls", label: "Controls" },
  { id: "keybinds", label: "Keybinds" },
  { id: "audio", label: "Audio" },
  { id: "video", label: "Video" },
  { id: "crosshair", label: "Crosshair" },
  { id: "controller", label: "Controller" },
  { id: "credits", label: "Credits" },
];

/** Tooltip on disabled rows. */
const NOT_YET = "Not in HALOGEN yet";

/** Third-party models that require attribution (CC-BY 4.0), plus the CC0 sources. Full list: /models/CREDITS.txt. */
const CREDITS: [string, string][] = [
  ["Vanta — “M4 Carbine” by SINNIK", "Sketchfab · CC BY 4.0"],
  ["Breaker (shotgun) and Lance (sniper) — DEADSHOT.io models", "Used with the author’s permission"],
  ["Industrial Zone map — “Low Poly Industrial Zone” by novikto", "Sketchfab · CC BY 4.0"],
  ["Shipping containers — “Freight shipping container - Rusted” by Sousinho", "Sketchfab · CC BY 4.0"],
  ["Crates — “Wooden Boxes” by MaX3Dd", "Sketchfab · CC BY 4.0"],
  ["Hornet — “MP5 Submachine Gun” by Rotuma", "Sketchfab · CC BY 4.0"],
  ["MP40 — “MP40 - Final” by Matt Rafferty", "Sketchfab · CC BY 4.0"],
  ["Rocks, drums, trees, backdrop, textures", "Poly Haven · CC0"],
  ["Operator — “S.W.A.T. Operator- 4k Followers Special Remaster” by SpatialNeglect (jeandiz); gloves bobeer, NVGs VassKacsoHunor, helmet Simon Coenen, uniform Bzovius, boots Albin, balaclava Shedmon", "Sketchfab · CC BY 4.0"],
  ["Animations", "Mixamo"],
  ["First-person M4 arms and animations — “M4 - FPS Weapon Animations Pack (v.1)” by BarcodeGames", "Sketchfab · CC BY 4.0"],
  ["Maps — “Fps Tdm Map” and “Fps TDM map version 2” by Riyan (@Riyan.Afridi)", "Sketchfab · CC BY 4.0"],
  ["All sounds, bullet holes, scope and trail images — DEADSHOT.io", "With permission"],
];

/** Keyboard binds in DEADSHOT's order; `null` = a DEADSHOT action HALOGEN does not have (shown disabled). */
const KEYBINDS: [string, Action | null, string?][] = [
  ["Forward", "forward"],
  ["Backward", "back"],
  ["Left", "left"],
  ["Right", "right"],
  ["Slide", "sprint"],
  ["Crouch", "crouch"],
  ["ADS", "ads"],
  ["Shoot", "fire"],
  ["Jump", "jump"],
  ["Reload", "reload"],
  ["Leaderboard", "scoreboard"],
  ["Inspect", null, "F"],
  ["Party Chat", null, "P"],
  ["Quick Chat", null, "Z"],
  ["Buy Menu", null, "B"],
  ["Use", null, "E"],
  ["Smoke", null, "4"],
  ["Flash", null, "5"],
  ["Molotov", null, "6"],
  ["Bomb", null, "V"],
  ["Drop Weapon", null, "G"],
  ["Knife", null, "3"],
  ["Spray", null, "T"],
];
/** HALOGEN actions DEADSHOT has no bind for. */
const EXTRA_BINDS: [string, Action][] = [
  ["Fire Mode", "fireMode"],
  ["Switch Camera", "view"],
];

/** Controller binds in DEADSHOT's order (HALOGEN's controller layout is fixed). */
const PAD_BINDS: [string, Action | null][] = [
  ["Jump", "jump"],
  ["Slide", "sprint"],
  ["Crouch", "crouch"],
  ["Reload", "reload"],
  ["ADS", "ads"],
  ["Shoot", "fire"],
  ["Inspect", null],
  ["Scoreboard", "scoreboard"],
  ["Chat", null],
  ["Knife", null],
  ["Utility", null],
  ["Bomb", null],
  ["Use", null],
  ["Buy Menu", null],
  ["Drop Weapon", null],
  ["Spray", null],
  ["Quick Chat", null],
];

const PAD_TUNING: (keyof SettingsData)[] = ["padEnabled", "padSensitivity", "padSensitivityY", "padAdsSensitivity", "padInvertY", "padDeadzone", "aimAssist"];
const ALL_KEYS: (keyof SettingsData)[] = [
  "showFps",
  "showNetStats",
  "rawInput",
  "invertY",
  "sensitivity",
  "adsSensitivity",
  "toggleAds",
  "bindings",
  "masterVolume",
  "sfxVolume",
  "antiAliasing",
  "fov",
  "renderScale",
  "tracers",
  "crosshair",
  ...PAD_TUNING,
];

// ── Row controls ───────────────────────────────────────────────────────

export const toggle = (value: boolean, onChange: (v: boolean) => void, disabled = false) => {
  const b = h("button", { class: `ds-toggle${value ? " on" : ""}`, attrs: { type: "button", role: "switch", "aria-checked": value, disabled } });
  b.addEventListener("click", () => {
    const on = !b.classList.contains("on");
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
    onChange(on);
  });
  return b;
};

/** Slider plus an editable number box, as in DEADSHOT. */
export const slider = (o: { min: number; max: number; step: number; value: number; digits: number; onChange?: (v: number) => void; disabled?: boolean }) => {
  const range = h("input", { attrs: { type: "range", min: o.min, max: o.max, step: o.step, value: o.value, disabled: !!o.disabled } });
  const box = h("input", { class: "ds-num", attrs: { type: "text", inputmode: "decimal", value: o.value.toFixed(o.digits), disabled: !!o.disabled, spellcheck: "false" } });
  const paint = (v: number) => {
    range.style.setProperty("--fill", `${((v - o.min) / (o.max - o.min)) * 100}%`);
    box.value = v.toFixed(o.digits);
  };
  range.addEventListener("input", () => {
    const v = Number(range.value);
    paint(v);
    o.onChange?.(v);
  });
  box.addEventListener("change", () => {
    let v = Number(box.value);
    if (!Number.isFinite(v)) v = Number(range.value);
    v = Math.min(o.max, Math.max(o.min, Math.round(v / o.step) * o.step));
    range.value = String(v);
    paint(v);
    o.onChange?.(v);
  });
  box.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") box.blur();
  });
  paint(o.value);
  return h("div", { class: "ds-slider" }, range, box);
};

const select = <T extends string>(options: { value: T; label: string }[], value: T, onChange?: (v: T) => void, disabled = false) => {
  const s = h("select", { class: "ds-select", attrs: { disabled } }, ...options.map((o) => h("option", { attrs: { value: o.value, selected: o.value === value } }, o.label)));
  s.addEventListener("change", () => onChange?.(s.value as T));
  return s;
};

export const button = (label: string, onClick?: () => void, disabled = false) => h("button", { class: "ds-btn", attrs: { type: "button", disabled }, onclick: () => onClick?.() }, label);

/** One settings row: label on the left, control on the right. A disabled row is a DEADSHOT feature HALOGEN lacks. */
export const row = (label: string, control: HTMLElement, disabled = false) =>
  h("div", { class: `ds-row${disabled ? " off" : ""}`, attrs: disabled ? { title: NOT_YET } : {} }, h("span", { class: "ds-label" }, label), h("div", { class: "ds-ctl" }, control));

export const title = (text: string) => h("div", { class: "ds-title" }, text);

/** Full settings UI with live-applied, persisted values. */
export class SettingsPanel {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;
  private readonly nav: HTMLElement;
  private readonly sections = new Map<SectionId, HTMLElement>();
  private readonly navButtons = new Map<SectionId, HTMLElement>();

  constructor(
    private readonly settings: Settings,
    private readonly input: Input,
    onClose?: () => void,
  ) {
    this.nav = h("nav", { class: "ds-nav" });
    for (const s of SECTIONS) {
      const b = h("button", { attrs: { type: "button" }, onclick: () => this.jump(s.id) }, s.label);
      this.navButtons.set(s.id, b);
      this.nav.append(b);
    }
    if (onClose) this.nav.append(h("button", { class: "ds-done", attrs: { type: "button" }, onclick: () => onClose() }, "Done"));
    this.list = h("div", { class: "ds-list" });
    this.list.addEventListener("scroll", () => this.markActive(), { passive: true });
    this.el = h("div", { class: "panel settings-panel ds-settings" }, this.nav, h("div", { class: "ds-scroll" }, this.list));
    this.render();
    requestAnimationFrame(() => this.markActive());
  }

  private set(mut: (d: SettingsData) => void) {
    this.settings.update(mut);
  }

  private jump(id: SectionId) {
    const s = this.sections.get(id);
    if (s) this.list.scrollTo({ top: s.offsetTop - this.list.offsetTop, behavior: "smooth" });
  }

  /** Highlight the sidebar entry of the section at the top of the list. */
  private markActive() {
    const top = this.list.scrollTop + this.list.offsetTop + 24;
    let cur: SectionId = "general";
    // Not laid out yet (before the panel is on screen): every offset reads 0.
    if (this.list.clientHeight > 0) for (const [id, el] of this.sections) if (el.offsetTop <= top) cur = id;
    // At the very bottom, the last short sections can never reach the top.
    const l = this.list;
    if (l.scrollTop > 0 && l.scrollHeight > l.clientHeight + 2 && l.scrollTop + l.clientHeight >= l.scrollHeight - 2) cur = SECTIONS[SECTIONS.length - 1].id;
    for (const [id, b] of this.navButtons) b.classList.toggle("on", id === cur);
  }

  private section(id: SectionId, ...rows: (HTMLElement | null)[]) {
    const el = h("section", { class: "ds-section" }, title(SECTIONS.find((s) => s.id === id)!.label), ...rows);
    this.sections.set(id, el);
    return el;
  }

  private render() {
    const keep = this.list.scrollTop;
    clear(this.list);
    this.sections.clear();
    this.list.append(this.general(), this.controls(), this.keybinds(), this.audio(), this.video(), this.crosshair(), this.controller(), this.credits());
    this.list.scrollTop = keep;
    this.markActive();
  }

  // ── Sections ─────────────────────────────────────────────────────────

  private general() {
    const d = this.settings.data;
    const name = h("input", { class: "ds-input", attrs: { type: "text", maxlength: 16, value: d.playerName, "aria-label": "Callsign", spellcheck: "false" } });
    name.addEventListener("input", () => this.set((s) => (s.playerName = escapeName(name.value) || "Operator")));
    // Empty = the machine this page came from (e.g. a shared game link).
    const server = h("input", { class: "ds-input", attrs: { type: "text", value: d.serverUrl, placeholder: "Automatic", "aria-label": "Game server", spellcheck: "false" } });
    server.addEventListener("change", () => this.set((s) => (s.serverUrl = server.value.trim())));
    return this.section(
      "general",
      row("Region:", select([{ value: "auto", label: "Automatic" }], "auto", undefined, true), true),
      row("Language:", select([{ value: "default", label: "Default" }], "default", undefined, true), true),
      row(
        "Show FPS / Ping:",
        toggle(d.showFps || d.showNetStats, (v) =>
          this.set((s) => {
            s.showFps = v;
            s.showNetStats = v;
          }),
        ),
      ),
      row("Left-Handed:", toggle(false, () => {}, true), true),
      row("Callsign:", name),
      row("Game Server:", server),
    );
  }

  private controls() {
    const d = this.settings.data;
    return this.section(
      "controls",
      row("Raw Mouse Input:", toggle(d.rawInput, (v) => this.set((s) => (s.rawInput = v)))),
      row("Inverse Mouse Y:", toggle(d.invertY, (v) => this.set((s) => (s.invertY = v)))),
      row("Sensitivity:", slider({ min: 0.1, max: 10, step: 0.05, value: d.sensitivity, digits: 3, onChange: (v) => this.set((s) => (s.sensitivity = v)) })),
      row("Zoom Sens Multiplier:", slider({ min: 0.1, max: 1.5, step: 0.01, value: d.adsSensitivity, digits: 2, onChange: (v) => this.set((s) => (s.adsSensitivity = v)) })),
      row("Toggle ADS:", toggle(d.toggleAds, (v) => this.set((s) => (s.toggleAds = v)))),
    );
  }

  private keybinds() {
    const sec = this.section("keybinds");
    const paint = () => {
      sec.querySelectorAll(".ds-row").forEach((r) => r.remove());
      const b = this.settings.data.bindings;
      const counts = new Map<string, number>();
      for (const c of Object.values(b)) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
      const bindRow = (label: string, a: Action | null, shown?: string) => {
        if (!a) return h("div", { class: "ds-row off", attrs: { title: NOT_YET } }, h("span", { class: "ds-label" }, label), h("div", { class: "ds-ctl ds-bind" }, h("button", { class: "ds-key", attrs: { type: "button", disabled: true } }, shown ?? ""), h("button", { class: "ds-clear", attrs: { type: "button", disabled: true } }, "✕")));
        const code = b[a];
        const key = h("button", { class: `ds-key${code && (counts.get(code) ?? 0) > 1 ? " conflict" : ""}`, attrs: { type: "button", "aria-label": `Rebind ${label}` } }, code ? bindingLabel(code) : "Unbound");
        key.addEventListener("click", () => {
          key.classList.add("listening");
          key.textContent = "Press a key…";
          // Arm on the next frame so this click isn't captured.
          setTimeout(() => {
            this.input.captureNext = (newCode) => {
              if (newCode && newCode !== "Escape") this.set((s) => (s.bindings[a] = newCode));
              paint();
            };
          }, 0);
        });
        const clr = h("button", { class: "ds-clear", attrs: { type: "button", "aria-label": `Clear ${label}` } }, "✕");
        clr.addEventListener("click", () => {
          this.set((s) => (s.bindings[a] = ""));
          paint();
        });
        return h("div", { class: "ds-row" }, h("span", { class: "ds-label" }, label), h("div", { class: "ds-ctl ds-bind" }, key, clr));
      };
      for (const [label, a, shown] of KEYBINDS) sec.append(bindRow(label, a, shown));
      for (const [label, a] of EXTRA_BINDS) sec.append(bindRow(label, a));
    };
    paint();
    return sec;
  }

  private audio() {
    const d = this.settings.data;
    const pct = (v: number) => Math.round(v * 100);
    return this.section(
      "audio",
      row("Master Volume:", slider({ min: 0, max: 100, step: 1, value: pct(d.masterVolume), digits: 0, onChange: (v) => this.set((s) => (s.masterVolume = v / 100)) })),
      row("Sound Effects:", slider({ min: 0, max: 100, step: 1, value: pct(d.sfxVolume), digits: 0, onChange: (v) => this.set((s) => (s.sfxVolume = v / 100)) })),
      row("Ambient Noise:", slider({ min: 0, max: 100, step: 1, value: 100, digits: 0, disabled: true }), true),
    );
  }

  private video() {
    const d = this.settings.data;
    const red = [{ value: "red", label: "Red" }];
    return this.section(
      "video",
      row("Anti-Aliasing:", toggle(d.antiAliasing, (v) => this.set((s) => (s.antiAliasing = v)))),
      row("Low Latency Rendering:", toggle(false, () => {}, true), true),
      row(
        "Fullscreen:",
        toggle(!!document.fullscreenElement, (v) => {
          if (v && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
          else if (!v && document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
        }),
      ),
      row("Field of View:", slider({ min: 70, max: 120, step: 1, value: d.fov, digits: 0, onChange: (v) => this.set((s) => (s.fov = v)) })),
      row("Resolution:", slider({ min: 0.5, max: 1, step: 0.05, value: d.renderScale, digits: 2, onChange: (v) => this.set((s) => (s.renderScale = v)) })),
      row("FP Bullet Tracers:", toggle(d.tracers, (v) => this.set((s) => (s.tracers = v)))),
      row("Enemy Outline:", select(red, "red", undefined, true), true),
      row("Sight Color:", select(red, "red", undefined, true), true),
    );
  }

  private crosshair() {
    const d = this.settings.data;
    const preview = h("div", { class: "ds-ch-preview" });
    const paint = () => preview.replaceChildren(buildCrosshair(this.settings.data.crosshair, 0));
    const setCh = (mut: (c: SettingsData["crosshair"]) => void) => {
      this.set((s) => mut(s.crosshair));
      paint();
    };
    paint();
    const color = h("input", { class: "ds-color", attrs: { type: "color", value: d.crosshair.color, "aria-label": "Crosshair colour" } });
    const hex = h("span", { class: "ds-hex" }, d.crosshair.color.toUpperCase());
    color.addEventListener("input", () => {
      hex.textContent = color.value.toUpperCase();
      setCh((c) => (c.color = color.value));
    });
    const sub = (t: string) => h("div", { class: "ds-sub" }, t);
    return this.section(
      "crosshair",
      preview,
      sub("Behavior"),
      row("Static Crosshair:", toggle(!d.crosshair.dynamic, (v) => setCh((c) => (c.dynamic = !v)))),
      row("Center Dot:", toggle(d.crosshair.dot, (v) => setCh((c) => (c.dot = v)))),
      sub("Color"),
      row("Color:", h("div", { class: "ds-colorpick" }, color, hex)),
      row("Alpha:", slider({ min: 0, max: 255, step: 1, value: d.crosshair.alpha, digits: 0, onChange: (v) => setCh((c) => (c.alpha = v)) })),
      sub("Shape"),
      row("Thickness:", slider({ min: 1, max: 8, step: 1, value: d.crosshair.thickness, digits: 0, onChange: (v) => setCh((c) => (c.thickness = v)) })),
      row("Length:", slider({ min: 0, max: 40, step: 1, value: d.crosshair.size, digits: 0, onChange: (v) => setCh((c) => (c.size = v)) })),
      row("Spacing:", slider({ min: 0, max: 30, step: 1, value: d.crosshair.gap, digits: 0, onChange: (v) => setCh((c) => (c.gap = v)) })),
      sub("Outline"),
      row(
        "Outline Thickness:",
        slider({
          min: 0,
          max: 4,
          step: 1,
          value: d.crosshair.outlineThickness,
          digits: 0,
          onChange: (v) =>
            setCh((c) => {
              c.outlineThickness = v;
              c.outline = v > 0;
            }),
        }),
      ),
      row("Outline Alpha:", slider({ min: 0, max: 255, step: 1, value: d.crosshair.outlineAlpha, digits: 0, onChange: (v) => setCh((c) => (c.outlineAlpha = v)) })),
    );
  }

  private controller() {
    const d = this.settings.data;
    const sub = (t: string) => h("div", { class: "ds-sub" }, t);
    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? [...navigator.getGamepads()].filter((p): p is Gamepad => !!p) : [];
    const status = h("span", { class: "ds-status" }, pads[0] ? pads[0].id.replace(/\s*\(.*\)\s*/, "").slice(0, 40) : "No controller connected");
    const auto = [{ value: "auto", label: "Auto" }];
    const off = (label: string, control: HTMLElement) => row(label, control, true);
    const labels = new Map<Action, string[]>();
    for (const m of PAD_LAYOUT) labels.set(m.action, [...(labels.get(m.action) ?? []), m.label]);
    const padBind = (label: string, a: Action | null) => {
      const shown = a ? (labels.get(a) ?? []).join(" / ") : "Unbound";
      // HALOGEN's controller layout is fixed: shown, not rebindable.
      return h("div", { class: "ds-row fixed", attrs: { title: a ? "Fixed controller layout" : NOT_YET } }, h("span", { class: "ds-label" }, `${label}:`), h("div", { class: "ds-ctl ds-bind" }, h("button", { class: "ds-key", attrs: { type: "button", disabled: true } }, shown), h("button", { class: "ds-clear", attrs: { type: "button", disabled: true } }, "✕")));
    };
    return this.section(
      "controller",
      sub("Device"),
      row("Active Controller:", status),
      row("Enable Gamepad:", toggle(d.padEnabled, (v) => this.set((s) => (s.padEnabled = v)))),
      off("Button Icons:", select(auto, "auto", undefined, true)),
      off("Confirm Button:", select(auto, "auto", undefined, true)),
      off("Button Layout:", select([{ value: "default", label: "Default Layout" }], "default", undefined, true)),
      off("Stick Layout:", select([{ value: "default", label: "Default" }], "default", undefined, true)),
      off("Touch Controls with Controller:", select(auto, "auto", undefined, true)),
      sub("Look"),
      row("Horizontal Sensitivity:", slider({ min: 0.3, max: 3, step: 0.05, value: d.padSensitivity, digits: 2, onChange: (v) => this.set((s) => (s.padSensitivity = v)) })),
      row("Vertical Sensitivity:", slider({ min: 0.3, max: 3, step: 0.05, value: d.padSensitivityY, digits: 2, onChange: (v) => this.set((s) => (s.padSensitivityY = v)) })),
      row("ADS Multiplier:", slider({ min: 0.1, max: 1.5, step: 0.01, value: d.padAdsSensitivity, digits: 2, onChange: (v) => this.set((s) => (s.padAdsSensitivity = v)) })),
      off("Scope Multiplier:", slider({ min: 0.5, max: 4, step: 0.05, value: 2, digits: 2, disabled: true })),
      row("Aim Assist Strength:", slider({ min: 0, max: 1, step: 0.5, value: d.aimAssist / 2, digits: 2, onChange: (v) => this.set((s) => (s.aimAssist = Math.round(v * 2))) })),
      off("Look Acceleration:", toggle(false, () => {}, true)),
      off("Invert Look X:", toggle(false, () => {}, true)),
      row("Invert Look Y:", toggle(d.padInvertY, (v) => this.set((s) => (s.padInvertY = v)))),
      off("Response Curve:", select([{ value: "exp", label: "Exponential" }], "exp", undefined, true)),
      sub("Deadzones"),
      row("Move Inner Deadzone:", slider({ min: 0.05, max: 0.4, step: 0.01, value: d.padDeadzone, digits: 2, onChange: (v) => this.set((s) => (s.padDeadzone = v)) })),
      off("Move Outer Deadzone:", slider({ min: 0, max: 0.4, step: 0.01, value: 0, digits: 2, disabled: true })),
      off("Look Inner Deadzone:", slider({ min: 0, max: 0.4, step: 0.01, value: 0.1, digits: 2, disabled: true })),
      off("Look Outer Deadzone:", slider({ min: 0, max: 0.4, step: 0.01, value: 0, digits: 2, disabled: true })),
      off("Trigger Activation:", slider({ min: 0, max: 1, step: 0.05, value: 0.5, digits: 2, disabled: true })),
      off("Invert Move X:", toggle(false, () => {}, true)),
      off("Invert Move Y:", toggle(false, () => {}, true)),
      sub("Vibration"),
      off("Vibration:", toggle(false, () => {}, true)),
      off("Vibration Strength:", slider({ min: 0, max: 1, step: 0.05, value: 0.7, digits: 2, disabled: true })),
      off("Test Vibration:", button("Test", undefined, true)),
      sub("Bindings"),
      ...PAD_BINDS.map(([label, a]) => padBind(label, a)),
      sub("Reset"),
      row("Bindings:", button("Reset Bindings", () => this.reset(["bindings"]))),
      row("Tuning:", button("Reset Tuning", () => this.reset(PAD_TUNING))),
      row("Everything:", button("Reset All", () => this.reset(ALL_KEYS))),
    );
  }

  private credits() {
    return this.section(
      "credits",
      ...CREDITS.map(([what, src]) => h("div", { class: "ds-row ds-credit" }, h("span", { class: "ds-label" }, what), h("div", { class: "ds-ctl" }, h("span", { class: "ds-status" }, src)))),
      h("div", { class: "ds-note" }, "Models were simplified and re-textured for the game. CC BY 4.0: creativecommons.org/licenses/by/4.0"),
    );
  }

  private reset(keys: (keyof SettingsData)[]) {
    this.settings.resetSection(keys.filter((k) => k in DEFAULT_SETTINGS));
    this.render();
  }

  refresh() {
    this.render();
  }
}
