/** Build id stamped by vite.config.ts at build time ("dev" on the dev server). */
declare const __BUILD_ID__: string;
export const BUILD_ID: string = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";

/**
 * Notices when the server that served this page has a newer client build
 * (`npm run build` / `npm run host` while friends have the game open): polls
 * `version.json` (written next to index.html by the build) every 30 s and when
 * the tab becomes visible again, and calls `onUpdate` once. Disabled on the dev
 * server, where Vite reloads changed modules itself.
 */
export class VersionCheck {
  available = false;
  private checking = false;

  constructor(private readonly onUpdate: () => void) {
    if (BUILD_ID === "dev" || !/^https?:$/.test(location.protocol)) return;
    window.setInterval(() => void this.check(), 30_000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void this.check();
    });
  }

  private async check() {
    if (this.available || this.checking) return;
    this.checking = true;
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}version.json`, { cache: "no-store" });
      if (!r.ok) return;
      const j = (await r.json()) as { build?: unknown };
      if (typeof j.build === "string" && j.build !== BUILD_ID) {
        this.available = true;
        this.onUpdate();
      }
    } catch {
      // Server restarting or offline: try again next time.
    } finally {
      this.checking = false;
    }
  }
}
