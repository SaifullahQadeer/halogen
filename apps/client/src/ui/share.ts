import type { ServerInfo } from "@halogen/shared";
import { h } from "./dom";

export const isLoopback = (host: string) => host === "localhost" || host === "[::1]" || host === "::1" || host.startsWith("127.");

/** "https://x.hostingerpreview.com/" → "https://x.hostingerpreview.com". */
export const displayUrl = (u: string) => u.replace(/\/+$/, "");

/**
 * The public link friends open (Hostinger Preview via `npm run share`), or null:
 * the page's own address when it was opened through the link, otherwise the
 * link the server reports.
 */
export const inviteUrl = (info: ServerInfo | null): string | null => {
  if (location.protocol === "https:" && location.hostname && !isLoopback(location.hostname)) return location.origin;
  return info?.urls.find((u) => /^https:\/\//.test(u)) ?? null;
};

/**
 * Copy text. navigator.clipboard only exists in secure contexts (https or
 * localhost); on a plain-http page fall back to a hidden
 * textarea + execCommand("copy").
 */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* permission denied: try the legacy path */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.append(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
};

/** Read-only value + Copy button (network address, arena code). */
export const copyRow = (value: string, label: string, cls = "") => {
  const input = h("input", { class: `text-input net-url${cls ? ` ${cls}` : ""}`, attrs: { type: "text", readonly: true, value, spellcheck: "false", "aria-label": label } });
  input.addEventListener("focus", () => input.select());
  let reset: ReturnType<typeof setTimeout> | null = null;
  const btn = h(
    "button",
    {
      class: "btn small",
      attrs: { type: "button" },
      onclick: async () => {
        const ok = await copyText(value);
        if (!ok) {
          input.focus();
          input.select();
        }
        btn.textContent = ok ? "Copied" : "Press Ctrl+C";
        if (reset) clearTimeout(reset);
        reset = setTimeout(() => (btn.textContent = "Copy"), 1600);
      },
    },
    "Copy",
  );
  return h("div", { class: "input-row net-row" }, input, btn);
};
