import { account } from "../net/Account";
import { h } from "./dom";

type GoogleId = { initialize(o: { client_id: string; callback: (r: { credential: string }) => void }): void; renderButton(el: HTMLElement, o: Record<string, unknown>): void };
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
  }
}

let gsi: Promise<void> | null = null;
/** Google's sign-in script, only fetched when the server has a client id. */
const loadGsi = () =>
  (gsi ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Google sign-in could not load"));
    document.head.append(s);
  }));

/** Top-right of the menu: the player's account (guest or Google), stats and Google sign-in / sign-out. */
export const accountChip = (): { el: HTMLElement; dispose: () => void } => {
  const el = h("div", { class: "acct" });
  let rendered = "";
  const render = () => {
    const p = account.profile;
    const key = JSON.stringify([p?.id, p?.name, p?.signedIn, p?.stats.kills, p?.stats.deaths, p?.stats.wins, account.googleClientId]);
    if (key === rendered) return;
    rendered = key;
    el.replaceChildren();
    if (!p) return;
    const s = p.stats;
    el.append(h("div", { class: "acct-who", attrs: { title: `${s.matches} matches · ${s.wins} wins · ${s.assists} assists` } }, h("b", null, p.signedIn ? "Signed in" : "Guest"), h("span", null, `K ${s.kills} · D ${s.deaths} · W ${s.wins}`)));
    if (p.signedIn) {
      el.append(h("button", { class: "btn small", attrs: { type: "button" }, onclick: () => account.signOut() }, "Sign out"));
    } else if (account.googleClientId) {
      const slot = h("div", { class: "acct-google" });
      el.append(slot);
      void loadGsi()
        .then(() => {
          const id = window.google?.accounts.id;
          if (!id) return;
          id.initialize({ client_id: account.googleClientId, callback: (r) => void account.signInWithGoogle(r.credential) });
          id.renderButton(slot, { theme: "filled_black", size: "medium", text: "signin_with", shape: "rectangular" });
        })
        .catch(() => slot.remove());
    }
  };
  render();
  const off = account.onChange(render);
  return { el, dispose: off };
};
