type Child = Node | string | number | null | undefined | false | Child[];
type Handler = (e: Event) => void;
export interface Props {
  class?: string;
  style?: Partial<CSSStyleDeclaration> | string;
  attrs?: Record<string, string | number | boolean>;
  [key: `on${string}`]: Handler | undefined;
}

const append = (el: Element, c: Child) => {
  if (c === null || c === undefined || c === false) return;
  if (Array.isArray(c)) {
    for (const x of c) append(el, x);
    return;
  }
  el.append(c instanceof Node ? c : document.createTextNode(String(c)));
};

/** Tiny hyperscript helper for building DOM without a framework. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined) continue;
      if (k === "class") el.className = v as string;
      else if (k === "style") {
        if (typeof v === "string") el.setAttribute("style", v);
        else Object.assign(el.style, v);
      } else if (k === "attrs") {
        for (const [a, av] of Object.entries(v as Record<string, string | number | boolean>)) {
          if (av === false) continue;
          el.setAttribute(a, av === true ? "" : String(av));
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2).toLowerCase(), v as Handler);
      }
    }
  }
  append(el, children);
  return el;
}

export const clear = (el: Element) => {
  while (el.firstChild) el.removeChild(el.firstChild);
};

/** Write a text value only when it changed (keeps per-frame HUD updates cheap). */
export const setText = (el: HTMLElement, v: string) => {
  if (el.textContent !== v) el.textContent = v;
};

export const toggleClass = (el: Element, cls: string, on: boolean) => {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
};

export const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

export const escapeName = (s: string) => s.replace(/[<>&"]/g, "").slice(0, 16);
