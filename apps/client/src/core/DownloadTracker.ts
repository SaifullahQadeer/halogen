/**
 * How much of the game's files this page has downloaded so far, for the loading screen. The build writes
 * `asset-manifest.json` (total bytes of everything it ships); finished requests are read back from the
 * browser's own resource timing, so cached files count too and a second visit fills at once.
 */
export class DownloadTracker {
  /** Bytes the game ships (0 when there is no manifest, e.g. on the dev server). */
  total = 0;

  constructor() {
    // The default buffer keeps 250 requests: the game makes more than that.
    performance.setResourceTimingBufferSize?.(2000);
    void fetch(`${import.meta.env.BASE_URL}asset-manifest.json`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ bytes?: number }>) : null))
      .then((j) => {
        if (j && typeof j.bytes === "number") this.total = j.bytes;
      })
      .catch(() => undefined);
  }

  /** Bytes of the finished requests to this site. */
  loaded(): number {
    let n = 0;
    for (const e of performance.getEntriesByType("resource") as PerformanceResourceTiming[]) {
      if (!e.name.startsWith(location.origin) || /asset-manifest\.json|version\.json|__halogen/.test(e.name)) continue;
      n += e.encodedBodySize || e.decodedBodySize || 0;
    }
    return n;
  }

  /** 0..0.99 (never the full 1: more may be on its way), 0 when the total is unknown. */
  fraction(): number {
    return this.total > 0 ? Math.min(0.99, this.loaded() / this.total) : 0;
  }

  label(): string {
    const mb = (b: number) => (b / 1048576).toFixed(b >= 1.048576e7 ? 0 : 1);
    return this.total > 0 ? `Downloading game files · ${Math.round(this.fraction() * 100)}% (${mb(this.loaded())} of ${mb(this.total)} MB)` : `Downloading game files · ${mb(this.loaded())} MB`;
  }
}
