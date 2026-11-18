import type { ServerInfo } from "@halogen/shared";
import { h } from "./dom";

/** Private / link-local ranges first, virtual adapters (WSL, Hyper-V: 172.16/12) last. */
const lanRank = (u: string) => {
  const host = (() => {
    try {
      return new URL(u).hostname;
    } catch {
      return u;
    }
  })();
  if (host.startsWith("192.168.")) return 0;
  if (host.startsWith("10.")) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return 3;
  return 2;
};

export const isLoopback = (host: string) => host === "localhost" || host === "[::1]" || host === "::1" || host.startsWith("127.");

/** "http://192.168.1.24:2567/" → "http://192.168.1.24:2567". */
export const displayUrl = (u: string) => u.replace(/\/+$/, "");

/** Addresses friends open in their browser to reach this game, or null when unknown. */
export const shareUrls = (info: ServerInfo | null): { urls: string[]; devHint: boolean } | null => {
  if (info && info.urls.length) {
    let urls = [...info.urls].sort((a, b) => lanRank(a) - lanRank(b));
    // The game server doesn't serve the client (dev): friends open the page's own port on the host's LAN IP.
    if (!info.clientServed) {
      urls = urls.map((u) => {
        try {
          const x = new URL(u);
          x.protocol = location.protocol;
          x.port = location.port;
          return `${x.origin}/`;
        } catch {
          return u;
        }
      });
    }
    return { urls: [...new Set(urls)].slice(0, 3), devHint: !info.clientServed && import.meta.env.DEV };
  }
  // No info endpoint: the address this page was opened on works for others unless it is loopback.
  if (location.hostname && !isLoopback(location.hostname)) return { urls: [`${location.origin}/`], devHint: false };
  return null;
};

/**
 * Copy text. navigator.clipboard only exists in secure contexts (https or
 * localhost); a friend's LAN page is plain http, so fall back to a hidden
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
