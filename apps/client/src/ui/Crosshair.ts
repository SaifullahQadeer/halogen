import type { SettingsData } from "../core/Settings";
import { h } from "./dom";

type Cfg = SettingsData["crosshair"];

/** Per-element cache so the per-frame update only touches what changed. */
interface State {
  key: string;
  look: string;
  extra: number;
  /** Cross arms (left, right, top, bottom); empty for dot/circle styles. */
  arms: HTMLElement[];
}
const states = new WeakMap<HTMLElement, State>();

/** `#rrggbb` + alpha 0-255 → rgba(). */
const withAlpha = (hex: string, a: number) => {
  const n = parseInt(hex.replace("#", ""), 16);
  return Number.isFinite(n) ? `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${(a / 255).toFixed(3)})` : hex;
};

/** Build a crosshair element; `extraGap` (px) widens it for spread. */
export const buildCrosshair = (cfg: Cfg, extraGap: number): HTMLElement => {
  const el = h("div", { class: "crosshair" });
  applyCrosshair(el, cfg, extraGap);
  return el;
};

/**
 * Called every frame by the HUD. The static look (colour, size, base gap) is
 * written only when the settings change; dynamic spread moves the cross arms
 * with `transform` (no layout), in whole pixels so the lines stay crisp.
 */
export const applyCrosshair = (el: HTMLElement, cfg: Cfg, extraGap: number) => {
  let s = states.get(el);
  const key = `${cfg.style}|${cfg.dot}`;
  if (!s || s.key !== key) {
    el.dataset.key = key;
    el.replaceChildren();
    const arms: HTMLElement[] = [];
    if (cfg.style === "cross") for (const c of ["l", "r", "t", "b"]) arms.push(el.appendChild(h("i", { class: c })));
    if (cfg.style === "circle") el.append(h("i", { class: "ring" }));
    if (cfg.dot || cfg.style === "dot") el.append(h("i", { class: "dot" }));
    s = { key, look: "", extra: -1, arms };
    states.set(el, s);
  }
  const extra = cfg.dynamic && Number.isFinite(extraGap) ? Math.max(0, Math.round(extraGap)) : 0;
  const ring = cfg.style === "circle";
  // The ring's size is its gap, so it still takes the spread through the variable.
  const gap = Math.round(cfg.gap) + (ring ? extra : 0);
  const look = `${cfg.color}|${cfg.alpha}|${cfg.size}|${cfg.thickness}|${gap}|${cfg.outlineThickness}|${cfg.outlineAlpha}`;
  if (s.look !== look) {
    s.look = look;
    el.style.setProperty("--ch-color", withAlpha(cfg.color, cfg.alpha ?? 255));
    el.style.setProperty("--ch-size", `${cfg.size}px`);
    el.style.setProperty("--ch-th", `${cfg.style === "dot" ? Math.max(3, cfg.thickness + 1) : cfg.thickness}px`);
    el.style.setProperty("--ch-gap", `${gap}px`);
    const ot = cfg.outlineThickness ?? 1;
    el.style.setProperty("--ch-outline", ot > 0 ? `0 0 0 ${ot}px rgba(0,0,0,${((cfg.outlineAlpha ?? 166) / 255).toFixed(3)})` : "none");
  }
  if (s.arms.length && s.extra !== extra) {
    s.extra = extra;
    const [l, r, t, b] = s.arms;
    const tf = extra === 0 ? "" : null;
    l.style.transform = tf ?? `translateX(${-extra}px)`;
    r.style.transform = tf ?? `translateX(${extra}px)`;
    t.style.transform = tf ?? `translateY(${-extra}px)`;
    b.style.transform = tf ?? `translateY(${extra}px)`;
  }
};
