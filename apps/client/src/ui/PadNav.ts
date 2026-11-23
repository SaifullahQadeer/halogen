import type { PadMenuKey } from "../core/Gamepad";

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [role="button"], [role="tab"], [tabindex="0"]';
const FOCUS_CLASS = "pad-focus";

const visible = (el: HTMLElement): boolean => {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== "hidden" && cs.display !== "none" && cs.pointerEvents !== "none";
};

const centre = (el: HTMLElement): [number, number] => {
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
};

const clear = () => {
  for (const el of document.querySelectorAll("." + FOCUS_CLASS)) el.classList.remove(FOCUS_CLASS);
};

/** The element the controller currently points at inside `root`, if any. */
const current = (root: HTMLElement): HTMLElement | null => {
  const el = root.querySelector<HTMLElement>("." + FOCUS_CLASS);
  return el && visible(el) ? el : null;
};

/**
 * Directional menu navigation for a controller: moves a highlight between the visible
 * buttons/inputs of `root` by screen position, A clicks the highlighted one, and left/right
 * adjust a highlighted slider. Returns true when the key was used.
 */
export function padNavigate(root: HTMLElement, key: PadMenuKey): boolean {
  if (key === "start" || key === "back") return false;
  if (root.classList.contains("click-to-play")) {
    if (key === "confirm") root.click();
    return key === "confirm";
  }
  const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
  if (items.length === 0) return false;
  const cur = current(root);

  if (key === "confirm") {
    if (!cur) return false;
    if (cur instanceof HTMLInputElement && cur.type === "checkbox") cur.click();
    else if (!(cur instanceof HTMLInputElement && cur.type === "range")) cur.click();
    return true;
  }

  if (cur instanceof HTMLInputElement && cur.type === "range" && (key === "left" || key === "right")) {
    const step = Number(cur.step) || 1;
    const span = Number(cur.max) - Number(cur.min);
    const delta = Math.max(step, Math.round((span / 20 / step)) * step) * (key === "right" ? 1 : -1);
    cur.value = String(Math.min(Number(cur.max), Math.max(Number(cur.min), Number(cur.value) + delta)));
    cur.dispatchEvent(new Event("input", { bubbles: true }));
    cur.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  let next: HTMLElement | undefined;
  if (!cur) {
    // First press: the biggest main action (Play, Resume...), else the top-left-most control.
    const area = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };
    next =
      items.filter((el) => el.classList.contains("primary") || el.classList.contains("play-big")).sort((a, b) => area(b) - area(a))[0] ??
      [...items].sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return ra.top - rb.top || ra.left - rb.left;
      })[0];
  } else {
    const [cx, cy] = centre(cur);
    let best = Infinity;
    for (const el of items) {
      if (el === cur) continue;
      const [x, y] = centre(el);
      const dx = x - cx;
      const dy = y - cy;
      const along = key === "up" ? -dy : key === "down" ? dy : key === "left" ? -dx : dx;
      const across = key === "up" || key === "down" ? Math.abs(dx) : Math.abs(dy);
      if (along <= 4) continue; // not in that direction
      const score = along + across * 2.2;
      if (score < best) {
        best = score;
        next = el;
      }
    }
  }
  if (!next) return true;
  clear();
  next.classList.add(FOCUS_CLASS);
  next.scrollIntoView({ block: "nearest" });
  return true;
}

/** Drop the highlight (menus closing). */
export const padNavClear = clear;
