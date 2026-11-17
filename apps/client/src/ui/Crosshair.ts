import type { SettingsData } from "../core/Settings";
import { h } from "./dom";

type Cfg = SettingsData["crosshair"];

/** Build a crosshair element; `extraGap` (px) widens it for spread. */
export const buildCrosshair = (cfg: Cfg, extraGap: number): HTMLElement => {
  const el = h("div", { class: "crosshair" });
  applyCrosshair(el, cfg, extraGap);
  return el;
};

export const applyCrosshair = (el: HTMLElement, cfg: Cfg, extraGap: number) => {
  const key = `${cfg.style}|${cfg.dot}`;
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.replaceChildren();
    if (cfg.style === "cross") for (const c of ["l", "r", "t", "b"]) el.append(h("i", { class: c }));
    if (cfg.style === "circle") el.append(h("i", { class: "ring" }));
    if (cfg.dot || cfg.style === "dot") el.append(h("i", { class: "dot" }));
  }
  el.style.setProperty("--ch-color", cfg.color);
  el.style.setProperty("--ch-size", `${cfg.size}px`);
  el.style.setProperty("--ch-th", `${cfg.style === "dot" ? Math.max(3, cfg.thickness + 1) : cfg.thickness}px`);
  el.style.setProperty("--ch-gap", `${Math.round(cfg.gap + (cfg.dynamic ? extraGap : 0))}px`);
  el.style.setProperty("--ch-outline", cfg.outline ? "0 0 0 1px rgba(0,0,0,0.65)" : "none");
};
