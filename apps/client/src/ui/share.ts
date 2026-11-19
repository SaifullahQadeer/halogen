import type { ServerInfo } from "@halogen/shared";
import { h } from "./dom";

export const isLoopback = (host: string) => host === "localhost" || host === "[::1]" || host === "::1" || host.startsWith("127.");

/** "https://x.hostingerpreview.com/" → "https://x.hostingerpreview.com". */
export const displayUrl = (u: string) => u.replace(/\/+$/, "");

/**
 * Links friends open: `pub` works from anywhere (Hostinger Preview via `npm run share`),
 * `lan` from the same Wi-Fi (the server listens on every interface). The page's own
 * address wins when it was opened through one of them.
 */
export const inviteLinks = (info: ServerInfo | null): { pub: string | null; lan: string | null } => {
  const pageRemote = !!location.hostname && !isLoopback(location.hostname);
  const pub = location.protocol === "https:" && pageRemote ? location.origin : (info?.urls.find((u) => /^https:\/\//.test(u)) ?? null);
  let lan: string | null = location.protocol === "http:" && pageRemote ? location.origin : null;
  if (!lan) {
    const u = info?.urls.find((x) => /^http:\/\//.test(x));
    if (u) {
      try {
        const x = new URL(u);
        // Dev: the game server doesn't serve the client, so friends open this page's port on the LAN IP.
        if (!info?.clientServed) x.port = location.port;
        lan = x.origin;
      } catch {
        lan = null;
      }
    }
  }
  return { pub, lan };
};

/** The best single link to share (public first). */
export const inviteUrl = (info: ServerInfo | null): string | null => {
  const l = inviteLinks(info);
  return l.pub ?? l.lan;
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
