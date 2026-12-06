import * as THREE from "three";
import { Rng } from "@halogen/shared";

type Paint = (ctx: CanvasRenderingContext2D, s: number, rng: Rng) => void;

const makeCanvas = (size: number) => {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  return c;
};

/** Fine per-pixel grain to break up flat colour. */
const grain = (ctx: CanvasRenderingContext2D, s: number, rng: Rng, amount: number) => {
  const img = ctx.getImageData(0, 0, s, s);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rng.next() - 0.5) * amount;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
};

/** Soft blotches (stains, weathering), tile-wrapped. */
const blotches = (ctx: CanvasRenderingContext2D, s: number, rng: Rng, n: number, color: string, alpha: number, minR = 0.04, maxR = 0.2) => {
  for (let i = 0; i < n; i++) {
    const x = rng.next() * s,
      y = rng.next() * s,
      r = (minR + rng.next() * (maxR - minR)) * s;
    ctx.globalAlpha = alpha * (0.4 + rng.next() * 0.6);
    for (const ox of [-s, 0, s])
      for (const oy of [-s, 0, s]) {
        if (x + ox + r < 0 || x + ox - r > s || y + oy + r < 0 || y + oy - r > s) continue;
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, color);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
  }
  ctx.globalAlpha = 1;
};

/** Hairline cracks: jittered random walks. */
const cracks = (ctx: CanvasRenderingContext2D, s: number, rng: Rng, n: number, color: string, width: number) => {
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  for (let i = 0; i < n; i++) {
    let x = rng.next() * s,
      y = rng.next() * s,
      a = rng.next() * Math.PI * 2;
    const steps = 8 + rng.int(0, 18);
    ctx.lineWidth = width * (0.5 + rng.next());
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < steps; k++) {
      a += (rng.next() - 0.5) * 1.1;
      x += Math.cos(a) * s * 0.012;
      y += Math.sin(a) * s * 0.012;
      ctx.lineTo(x, y);
      if (rng.next() < 0.08) {
        // Branch.
        ctx.moveTo(x, y);
        a += (rng.next() < 0.5 ? -1 : 1) * 0.9;
      }
    }
    ctx.stroke();
  }
};

/** Vertical weathering streaks running down from the top of each tile. */
const streaks = (ctx: CanvasRenderingContext2D, s: number, rng: Rng, n: number, color: string, alpha: number) => {
  for (let i = 0; i < n; i++) {
    const x = rng.next() * s;
    const w = s * (0.004 + rng.next() * 0.02);
    const len = s * (0.15 + rng.next() * 0.75);
    const y0 = rng.next() < 0.6 ? 0 : rng.next() * s * 0.6;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + len);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = alpha * (0.3 + rng.next() * 0.7);
    ctx.fillStyle = g;
    ctx.fillRect(x, y0, w, len);
  }
  ctx.globalAlpha = 1;
};

/** Tiny aggregate specks (exposed gravel in concrete). */
const speckle = (ctx: CanvasRenderingContext2D, s: number, rng: Rng, n: number, colors: string[]) => {
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = colors[rng.int(0, colors.length)];
    const r = 0.5 + rng.next() * 1.6;
    ctx.beginPath();
    ctx.arc(rng.next() * s, rng.next() * s, r, 0, Math.PI * 2);
    ctx.fill();
  }
};

export interface TextureSet {
  map: THREE.Texture;
  normalMap?: THREE.Texture;
  /** Greyscale roughness (three reads the G channel). */
  roughnessMap?: THREE.Texture;
}

const finish = (tex: THREE.Texture, srgb: boolean, anisotropy: number) => {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
};

/** Build a tangent-space normal map from a greyscale height canvas. */
const normalFromHeight = (height: HTMLCanvasElement, strength: number): HTMLCanvasElement => {
  const s = height.width;
  const src = height.getContext("2d")!.getImageData(0, 0, s, s).data;
  const out = makeCanvas(s);
  const octx = out.getContext("2d")!;
  const img = octx.createImageData(s, s);
  const h = (x: number, y: number) => src[(((y + s) % s) * s + ((x + s) % s)) * 4] / 255;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
      const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
      const nz = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * s + x) * 4;
      img.data[i] = (-dx * nz * 0.5 + 0.5) * 255;
      img.data[i + 1] = (dy * nz * 0.5 + 0.5) * 255;
      img.data[i + 2] = nz * 255;
      img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
};

/**
 * Photo-scanned PBR sets (Poly Haven, CC0) shipped in /public/textures as
 * `<id>_diff.jpg`, `<id>_nor.jpg` (OpenGL normal) and `<id>_rough.jpg`, 1K.
 */
export const PHOTO_SETS = [
  "concrete_floor_worn_001",
  "concrete_wall_008",
  "precast_concrete_wall",
  "red_brick_03",
  "worn_corrugated_iron",
  "container_side",
  "weathered_planks",
  "metal_plate",
  "green_metal_rust",
  "rusty_metal_02",
  "painted_metal_shutter",
  "dry_ground_rocks",
  // Scanned models' own maps (UV-mapped, not tiled): see render/Scans.ts.
  "scan_0",
  "scan_1",
  "scan_2",
  "scan_3",
  "scan_4",
  "scan_5",
  "scan_6",
  "scan_7",
  "scan_8",
  "scan_9",
] as const;
export type PhotoId = (typeof PHOTO_SETS)[number];

/**
 * Painted look: the photo is reduced to broad colour masses with a little of
 * its detail laid back over the top, then saturated and lightly posterised,
 * the way a hand-painted game texture reads. Returns a 512² canvas.
 */
const paintOver = (img: CanvasImageSource): HTMLCanvasElement => {
  const S = 512;
  const small = makeCanvas(96);
  const sctx = small.getContext("2d")!;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(img, 0, 0, 96, 96);
  const c = makeCanvas(S);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(small, 0, 0, S, S);
  // Only a hint of the photo's detail over the smooth colour: plain, clean surfaces.
  ctx.globalAlpha = 0.2;
  ctx.drawImage(img, 0, 0, S, S);
  ctx.globalAlpha = 1;
  const data = ctx.getImageData(0, 0, S, S);
  const d = data.data;
  // Clean look: a little brighter and slightly calmer colour, no posterising or extra contrast.
  const q = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i],
      g = d[i + 1],
      b = d[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const s = 0.9; // saturation
    d[i] = q((l + (r - l) * s) * 1.04 + 4);
    d[i + 1] = q((l + (g - l) * s) * 1.04 + 4);
    d[i + 2] = q((l + (b - l) * s) * 1.04 + 4);
  }
  ctx.putImageData(data, 0, 0);
  return c;
};

export class TextureLibrary {
  /**
   * Stylised art direction (default): photo sets become painted colour maps
   * with no normal or roughness maps. Cheaper to shade and reads as one style.
   * Set before `preloadPhotos`.
   */
  static painted = true;
  private cache = new Map<string, TextureSet>();
  private photos = new Map<string, { diff: HTMLImageElement | ImageBitmap; set: TextureSet }>();
  constructor(private readonly anisotropy: number) {}

  /** Load every photo set (call during the loading screen). Missing files fall back to procedural. */
  async preloadPhotos(onProgress?: (f: number) => void) {
    const loader = new THREE.TextureLoader();
    const base = `${import.meta.env.BASE_URL}textures/`;
    let done = 0;
    const total = PHOTO_SETS.length * 3;
    const load = async (url: string, srgb: boolean) => {
      const t = await loader.loadAsync(url);
      finish(t, srgb, this.anisotropy);
      onProgress?.(++done / total);
      return t;
    };
    await Promise.all(
      PHOTO_SETS.map(async (id) => {
        try {
          const [map, normalMap, roughnessMap] = await Promise.all([load(`${base}${id}_diff.jpg`, true), load(`${base}${id}_nor.jpg`, false), load(`${base}${id}_rough.jpg`, false)]);
          // Scanned models use glTF UVs (origin top-left): no vertical flip.
          if (id.startsWith("scan_")) for (const t of [map, normalMap, roughnessMap]) t.flipY = false;
          // Scanned models keep their photo colour and normal map in both styles:
          // their simplified meshes rely on it for surface detail.
          if (TextureLibrary.painted && id.startsWith("scan_")) {
            roughnessMap.dispose();
            this.photos.set(id, { diff: map.image as HTMLImageElement, set: { map, normalMap } });
          } else if (TextureLibrary.painted) {
            const canvas = paintOver(map.image as CanvasImageSource);
            for (const t of [map, normalMap, roughnessMap]) t.dispose();
            this.photos.set(id, { diff: canvas as unknown as HTMLImageElement, set: { map: finish(new THREE.CanvasTexture(canvas), true, this.anisotropy) } });
          } else {
            this.photos.set(id, { diff: map.image as HTMLImageElement, set: { map, normalMap, roughnessMap } });
          }
        } catch (err) {
          console.warn(`[textures] ${id} unavailable, using procedural fallback`, err);
        }
      }),
    );
  }

  /** A loaded photo set, or null (not shipped / failed to load). */
  photo(id: PhotoId): TextureSet | null {
    return this.photos.get(id)?.set ?? null;
  }

  /**
   * Re-coloured variant of a photo set: the colour map is converted to
   * luminance and multiplied by `tint` (keeping `keep` of the original hue),
   * then scaled by `gain`. Normal and roughness are shared. `flat` (0..1) pulls the luminance towards its mean so
   * a speckled photo reads as clean painted panels (the large-scale ribs stay, the grit fades).
   */
  photoTinted(id: PhotoId, tint: number, keep = 0.15, gain = 1, flat = 0): TextureSet | null {
    const key = flat > 0 ? `photo:${id}:${tint}:${keep}:${gain}:f${flat}` : `photo:${id}:${tint}:${keep}:${gain}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const src = this.photos.get(id);
    if (!src) return null;
    const img = src.diff;
    const w = img.width,
      h = img.height;
    const c = makeCanvas(w);
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img as CanvasImageSource, 0, 0);
    const data = ctx.getImageData(0, 0, w, h);
    const d = data.data;
    // Tint in display (sRGB) space.
    const tr = ((tint >> 16) & 255) / 255,
      tg = ((tint >> 8) & 255) / 255,
      tb = (tint & 255) / 255;
    let mean = 0;
    if (flat > 0) {
      for (let i = 0; i < d.length; i += 4) mean += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      mean /= d.length / 4;
    }
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i],
        g = d[i + 1],
        b = d[i + 2];
      let l0 = 0.299 * r + 0.587 * g + 0.114 * b;
      if (flat > 0) l0 += (mean - l0) * flat;
      const l = l0 * 1.35;
      d[i] = Math.min(255, (r * keep + l * tr * (1 - keep)) * gain);
      d[i + 1] = Math.min(255, (g * keep + l * tg * (1 - keep)) * gain);
      d[i + 2] = Math.min(255, (b * keep + l * tb * (1 - keep)) * gain);
    }
    ctx.putImageData(data, 0, 0);
    const map = finish(new THREE.CanvasTexture(c), true, this.anisotropy);
    const set: TextureSet = { map, normalMap: src.set.normalMap, roughnessMap: src.set.roughnessMap };
    this.cache.set(key, set);
    return set;
  }

  private build(key: string, size: number, color: Paint, height?: Paint, strength = 2, rough?: Paint): TextureSet {
    const hit = this.cache.get(key);
    if (hit) return hit;
    const seed = [...key].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
    const cc = makeCanvas(size);
    color(cc.getContext("2d")!, size, new Rng(seed));
    const set: TextureSet = { map: finish(new THREE.CanvasTexture(cc), true, this.anisotropy) };
    if (height) {
      const hc = makeCanvas(size);
      const hctx = hc.getContext("2d")!;
      hctx.fillStyle = "#808080";
      hctx.fillRect(0, 0, size, size);
      height(hctx, size, new Rng(seed ^ 0x5bd1e995));
      set.normalMap = finish(new THREE.CanvasTexture(normalFromHeight(hc, strength)), false, this.anisotropy);
    }
    if (rough) {
      // Same seed as the colour pass so wet/worn areas line up with the stains.
      const rc = makeCanvas(size);
      rough(rc.getContext("2d")!, size, new Rng(seed));
      set.roughnessMap = finish(new THREE.CanvasTexture(rc), false, this.anisotropy);
    }
    this.cache.set(key, set);
    return set;
  }

  /** Poured concrete yard slabs (4 m, 2×2 slabs): aggregate, cracks, oil, wet patches. */
  floor() {
    const seams = (ctx: CanvasRenderingContext2D, s: number, col: string, w: number) => {
      ctx.fillStyle = col;
      for (let i = 0; i <= 2; i++) {
        ctx.fillRect((i * s) / 2 - w / 2, 0, w, s);
        ctx.fillRect(0, (i * s) / 2 - w / 2, s, w);
      }
    };
    const wet = (ctx: CanvasRenderingContext2D, s: number, rng: Rng, col: string, alpha: number) => blotches(ctx, s, rng, 7, col, alpha, 0.08, 0.22);
    return this.build(
      "floor",
      1024,
      (ctx, s, rng) => {
        ctx.fillStyle = "#6c6964";
        ctx.fillRect(0, 0, s, s);
        for (let q = 0; q < 4; q++) {
          const v = rng.int(92, 126);
          ctx.fillStyle = `rgba(${v},${v - 2},${v - 7},0.18)`;
          ctx.fillRect((q % 2) * (s / 2), Math.floor(q / 2) * (s / 2), s / 2, s / 2);
        }
        blotches(ctx, s, rng, 40, "rgba(36,31,27,1)", 0.22, 0.02, 0.12);
        blotches(ctx, s, rng, 16, "rgba(150,142,130,1)", 0.12, 0.05, 0.2);
        wet(ctx, s, new Rng(77), "rgba(28,26,24,1)", 0.22); // damp patches (match roughness)
        speckle(ctx, s, rng, 2600, ["rgba(40,38,35,0.5)", "rgba(150,145,138,0.45)", "rgba(90,84,76,0.5)"]);
        cracks(ctx, s, new Rng(4242), 14, "rgba(22,20,18,0.55)", 1.6);
        grain(ctx, s, rng, 20);
        seams(ctx, s, "rgba(26,24,22,0.85)", 4);
      },
      (ctx, s, rng) => {
        seams(ctx, s, "#2a2a2a", 6);
        cracks(ctx, s, new Rng(4242), 14, "#3a3a3a", 2);
        speckle(ctx, s, rng, 1800, ["#9a9a9a", "#707070"]);
      },
      3,
      (ctx, s) => {
        // Mild gloss variation only: a tiled mirror patch repeats visibly every
        // 4 m. Real puddles are placed as decals.
        ctx.fillStyle = "#ebebeb";
        ctx.fillRect(0, 0, s, s);
        wet(ctx, s, new Rng(77), "rgba(175,175,175,1)", 0.6);
        blotches(ctx, s, new Rng(5), 30, "rgba(205,205,205,1)", 0.5, 0.02, 0.1);
      },
    );
  }

  /** Board-formed concrete (2.4 m): form-tie holes, rust drips, rain streaks, efflorescence. */
  concrete(dark: boolean) {
    const base = dark ? "#64615d" : "#8a857e"; // dark concrete still reads as concrete in shade
    return this.build(
      dark ? "concreteDark" : "concrete",
      1024,
      (ctx, s, rng) => {
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, s, s);
        const boards = 8;
        for (let i = 0; i < boards; i++) {
          const v = rng.int(-14, 14);
          ctx.fillStyle = `rgba(${128 + v},${124 + v},${118 + v},0.12)`;
          ctx.fillRect(0, (i * s) / boards, s, s / boards);
          ctx.fillStyle = "rgba(0,0,0,0.2)";
          ctx.fillRect(0, (i * s) / boards, s, 2);
        }
        blotches(ctx, s, rng, 26, dark ? "rgba(8,8,8,1)" : "rgba(58,50,42,1)", 0.22, 0.03, 0.18);
        streaks(ctx, s, rng, 46, dark ? "rgba(10,10,10,1)" : "rgba(48,44,40,1)", 0.4);
        streaks(ctx, s, rng, 10, "rgba(220,215,205,1)", 0.12); // efflorescence
        speckle(ctx, s, rng, 1400, ["rgba(30,30,30,0.35)", "rgba(170,165,155,0.3)"]);
        // Form-tie holes with rust drips.
        for (const x of [0.25, 0.75])
          for (const y of [0.25, 0.75]) {
            ctx.fillStyle = "rgba(18,18,18,0.75)";
            ctx.beginPath();
            ctx.arc(x * s, y * s, 6, 0, Math.PI * 2);
            ctx.fill();
            const g = ctx.createLinearGradient(0, y * s, 0, y * s + s * 0.18);
            g.addColorStop(0, "rgba(110,52,24,0.45)");
            g.addColorStop(1, "rgba(110,52,24,0)");
            ctx.fillStyle = g;
            ctx.fillRect(x * s - 3, y * s, 6, s * 0.18);
          }
        cracks(ctx, s, rng, 5, "rgba(20,20,20,0.4)", 1.3);
        grain(ctx, s, rng, 22);
      },
      (ctx, s, rng) => {
        ctx.fillStyle = "#3c3c3c";
        for (let i = 0; i < 8; i++) ctx.fillRect(0, (i * s) / 8, s, 3);
        for (const x of [0.25, 0.75])
          for (const y of [0.25, 0.75]) {
            ctx.beginPath();
            ctx.arc(x * s, y * s, 7, 0, Math.PI * 2);
            ctx.fill();
          }
        speckle(ctx, s, rng, 1200, ["#a0a0a0", "#6a6a6a"]);
      },
      2,
      (ctx, s, rng) => {
        ctx.fillStyle = "#e8e8e8";
        ctx.fillRect(0, 0, s, s);
        streaks(ctx, s, rng, 30, "rgba(150,150,150,1)", 0.5); // wet streaks are smoother
      },
    );
  }

  /** Diamond tread plate (1 m) with worn bright tops and grime. */
  treadPlate() {
    const diamonds = (ctx: CanvasRenderingContext2D, s: number, fill: string) => {
      const n = 10;
      ctx.fillStyle = fill;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const cx = ((x + (y % 2) * 0.5) / n) * s,
            cy = ((y + 0.5) / n) * s;
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(((y + x) % 2 ? 1 : -1) * 0.7);
          ctx.fillRect(-s / n / 2.6, -s / 100, s / n / 1.3, s / 50);
          ctx.restore();
        }
      }
    };
    return this.build(
      "tread",
      512,
      (ctx, s, rng) => {
        ctx.fillStyle = "#71767c";
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 18, "rgba(40,34,28,1)", 0.35);
        blotches(ctx, s, rng, 6, "rgba(96,52,30,1)", 0.25); // rust bloom
        diamonds(ctx, s, "rgba(200,205,212,0.4)");
        grain(ctx, s, rng, 18);
      },
      (ctx, s) => diamonds(ctx, s, "#d6d6d6"),
      4,
      (ctx, s, rng) => {
        ctx.fillStyle = "#8c8c8c";
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 18, "rgba(235,235,235,1)", 0.6);
        diamonds(ctx, s, "rgba(80,80,80,1)"); // polished tops
      },
    );
  }

  /** Painted steel (2 m) with chipped paint showing bare metal and scuffs. */
  paintedSteel() {
    return this.build(
      "steel",
      512,
      (ctx, s, rng) => {
        ctx.fillStyle = "#2f343b";
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 14, "rgba(15,15,15,1)", 0.3);
        // Chips: low contrast and blob-sized, or they shimmer as white dots at range.
        ctx.fillStyle = "rgba(74,78,82,0.45)";
        for (let i = 0; i < 70; i++) {
          ctx.beginPath();
          ctx.ellipse(rng.next() * s, rng.next() * s, 1 + rng.next() * 5, 1 + rng.next() * 3, rng.next() * 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = "rgba(150,158,166,0.08)";
        for (let i = 0; i < 60; i++) {
          ctx.lineWidth = rng.range(0.5, 1.5);
          ctx.beginPath();
          const x = rng.next() * s,
            y = rng.next() * s;
          ctx.moveTo(x, y);
          ctx.lineTo(x + rng.range(-30, 30), y + rng.range(-8, 8));
          ctx.stroke();
        }
        streaks(ctx, s, rng, 12, "rgba(90,46,24,1)", 0.3);
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.fillRect(0, s / 2 - 1, s, 2);
        grain(ctx, s, rng, 14);
      },
      (ctx, s) => {
        ctx.fillStyle = "#606060";
        ctx.fillRect(0, s / 2 - 2, s, 4);
      },
      2,
      (ctx, s, rng) => {
        ctx.fillStyle = "#9a9a9a";
        ctx.fillRect(0, 0, s, s);
        ctx.fillStyle = "#a8a8a8"; // chips as matte as the paint (glossy chips sparkle in the sun)
        for (let i = 0; i < 70; i++) {
          ctx.beginPath();
          ctx.ellipse(rng.next() * s, rng.next() * s, 1 + rng.next() * 5, 1 + rng.next() * 3, rng.next() * 3, 0, Math.PI * 2);
          ctx.fill();
        }
      },
    );
  }

  /** Yellow/black safety stripes (1 m), worn. */
  hazard() {
    return this.build("hazard", 256, (ctx, s, rng) => {
      ctx.fillStyle = "#d9a02e";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "#17171a";
      for (let i = -4; i < 8; i++) {
        ctx.beginPath();
        const x = (i * s) / 4;
        ctx.moveTo(x, 0);
        ctx.lineTo(x + s / 8, 0);
        ctx.lineTo(x + s / 8 + s, s);
        ctx.lineTo(x + s, s);
        ctx.fill();
      }
      blotches(ctx, s, rng, 16, "rgba(30,24,20,1)", 0.4);
      speckle(ctx, s, rng, 400, ["rgba(90,90,90,0.5)"]);
      grain(ctx, s, rng, 20);
    });
  }

  /** Reinforced polymer cargo crate (one face per 1.1 m). */
  crate() {
    const frame = (ctx: CanvasRenderingContext2D, s: number, col: string, w: number) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.strokeRect(w / 2, w / 2, s - w, s - w);
      ctx.beginPath();
      ctx.moveTo(w, w);
      ctx.lineTo(s - w, s - w);
      ctx.stroke();
    };
    return this.build(
      "crate",
      256,
      (ctx, s, rng) => {
        ctx.fillStyle = "#3d4c54";
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 10, "rgba(20,24,26,1)", 0.35);
        frame(ctx, s, "#61727b", 22);
        ctx.fillStyle = "#e3a72f";
        ctx.fillRect(s * 0.62, s * 0.16, s * 0.2, s * 0.06);
        ctx.fillStyle = "rgba(220,230,235,0.55)";
        ctx.font = `700 ${s * 0.09}px "Chakra Petch", sans-serif`;
        ctx.fillText("HX-07", s * 0.16, s * 0.84);
        streaks(ctx, s, rng, 8, "rgba(20,20,20,1)", 0.25);
        grain(ctx, s, rng, 16);
      },
      (ctx, s) => frame(ctx, s, "#c8c8c8", 22),
      3,
    );
  }

  /** Corrugated shipping container side (2.5 m): rust streaks, scrapes, faded paint. */
  container(kind: "rust" | "teal" | "sand") {
    const tint = { rust: "#86392a", teal: "#2b6863", sand: "#a3824f" }[kind];
    const ribs = (ctx: CanvasRenderingContext2D, s: number) => {
      const n = 14;
      for (let i = 0; i < n; i++) {
        const g = ctx.createLinearGradient((i * s) / n, 0, ((i + 1) * s) / n, 0);
        g.addColorStop(0, "#3a3a3a");
        g.addColorStop(0.5, "#d8d8d8");
        g.addColorStop(1, "#3a3a3a");
        ctx.fillStyle = g;
        ctx.fillRect((i * s) / n, 0, s / n, s);
      }
    };
    return this.build(
      `container-${kind}`,
      512,
      (ctx, s, rng) => {
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, s, s);
        const n = 14;
        for (let i = 0; i < n; i++) {
          ctx.fillStyle = i % 2 ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.08)";
          ctx.fillRect((i * s) / n, 0, s / n, s);
        }
        blotches(ctx, s, rng, 26, "rgba(170,160,150,1)", 0.12, 0.05, 0.25); // sun-faded paint
        blotches(ctx, s, rng, 34, "rgba(76,34,16,1)", kind === "rust" ? 0.5 : 0.3);
        streaks(ctx, s, rng, 40, "rgba(92,40,18,1)", 0.55); // rust runs from the top rail
        blotches(ctx, s, rng, 12, "rgba(10,10,10,1)", 0.22);
        ctx.strokeStyle = "rgba(190,190,185,0.35)"; // forklift scrapes
        for (let i = 0; i < 8; i++) {
          ctx.lineWidth = 1 + rng.next() * 2;
          ctx.beginPath();
          const x = rng.next() * s,
            y = s * (0.6 + rng.next() * 0.35);
          ctx.moveTo(x, y);
          ctx.lineTo(x + rng.range(-60, 60), y + rng.range(-4, 4));
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(0,0,0,0.4)";
        ctx.fillRect(0, 0, s, 6);
        ctx.fillRect(0, s - 6, s, 6);
        grain(ctx, s, rng, 18);
      },
      ribs,
      5,
      (ctx, s, rng) => {
        ctx.fillStyle = "#999999";
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 26, "rgba(230,230,230,1)", 0.4); // rusty = rough
        streaks(ctx, s, rng, 40, "rgba(235,235,235,1)", 0.5);
      },
    );
  }

  /** 200 L steel drum (one repeat = drum height): rolling hoops, chipped paint, rust. */
  drum(color: string) {
    return this.build(
      `drum-${color}`,
      512,
      (ctx, s, rng) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 18, "rgba(15,15,15,1)", 0.3, 0.03, 0.15);
        blotches(ctx, s, rng, 20, "rgba(110,50,22,1)", 0.4, 0.02, 0.1);
        streaks(ctx, s, rng, 24, "rgba(80,36,16,1)", 0.45);
        for (const y of [0.04, 0.33, 0.67, 0.96]) {
          ctx.fillStyle = "rgba(0,0,0,0.35)";
          ctx.fillRect(0, y * s - 6, s, 4);
          ctx.fillStyle = "rgba(255,255,255,0.12)";
          ctx.fillRect(0, y * s - 2, s, 3);
        }
        grain(ctx, s, rng, 16);
      },
      (ctx, s) => {
        for (const y of [0.04, 0.33, 0.67, 0.96]) {
          ctx.fillStyle = "#e0e0e0";
          ctx.fillRect(0, y * s - 5, s, 8);
        }
      },
      5,
    );
  }

  /** Wooden pallet planks (1.2 m). */
  pallet() {
    return this.build(
      "pallet",
      256,
      (ctx, s, rng) => {
        ctx.fillStyle = "#8a6f4c";
        ctx.fillRect(0, 0, s, s);
        const planks = 6;
        for (let i = 0; i < planks; i++) {
          const v = rng.int(-18, 18);
          ctx.fillStyle = `rgb(${130 + v},${103 + v},${70 + v})`;
          ctx.fillRect(0, (i * s) / planks + 2, s, s / planks - 6);
          ctx.strokeStyle = "rgba(70,50,30,0.35)";
          for (let k = 0; k < 6; k++) {
            ctx.lineWidth = 1;
            ctx.beginPath();
            const y = (i * s) / planks + 4 + rng.next() * (s / planks - 10);
            ctx.moveTo(0, y);
            ctx.bezierCurveTo(s * 0.3, y + rng.range(-3, 3), s * 0.6, y + rng.range(-3, 3), s, y);
            ctx.stroke();
          }
        }
        blotches(ctx, s, rng, 10, "rgba(40,30,20,1)", 0.35);
        grain(ctx, s, rng, 18);
      },
      (ctx, s) => {
        ctx.fillStyle = "#303030";
        for (let i = 0; i <= 6; i++) ctx.fillRect(0, (i * s) / 6 - 2, s, 5);
      },
      3,
    );
  }

  /** Steel bar grating (vents, drains): 0.5 m. */
  grating() {
    const bars = (ctx: CanvasRenderingContext2D, s: number, a: string, b: string) => {
      ctx.fillStyle = a;
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = b;
      for (let i = 0; i < 12; i++) ctx.fillRect((i * s) / 12, 0, s / 40, s);
      for (let i = 0; i < 3; i++) ctx.fillRect(0, (i * s) / 3, s, s / 60);
    };
    return this.build(
      "grating",
      256,
      (ctx, s, rng) => {
        bars(ctx, s, "#121314", "#5b5f63");
        blotches(ctx, s, rng, 8, "rgba(80,40,20,1)", 0.3);
      },
      (ctx, s) => bars(ctx, s, "#202020", "#e0e0e0"),
      6,
    );
  }

  /** Corrugated steel wall cladding (2 m): painted ribs, fastener rust runs, grime. */
  cladding() {
    const RIBS = 10;
    const ribs = (ctx: CanvasRenderingContext2D, s: number, light: string, dark: string) => {
      for (let i = 0; i < RIBS; i++) {
        const x0 = (i * s) / RIBS;
        const g = ctx.createLinearGradient(x0, 0, x0 + s / RIBS, 0);
        g.addColorStop(0, dark);
        g.addColorStop(0.18, light);
        g.addColorStop(0.42, light);
        g.addColorStop(0.6, dark);
        g.addColorStop(1, dark);
        ctx.fillStyle = g;
        ctx.fillRect(x0, 0, s / RIBS, s);
      }
    };
    return this.build(
      "cladding",
      512,
      (ctx, s, rng) => {
        ctx.fillStyle = "#8f989d";
        ctx.fillRect(0, 0, s, s);
        ribs(ctx, s, "rgba(255,255,255,0.10)", "rgba(0,0,0,0.12)");
        blotches(ctx, s, rng, 18, "rgba(70,74,76,1)", 0.18, 0.05, 0.25);
        blotches(ctx, s, rng, 10, "rgba(200,205,205,1)", 0.12, 0.08, 0.3); // sun-bleached panels
        // Panel lap seam + fastener rows with rust bleeding down.
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.fillRect(0, s * 0.5 - 2, s, 3);
        for (const y of [0.06, 0.52]) {
          for (let i = 0; i < RIBS; i++) {
            const x = ((i + 0.3) * s) / RIBS;
            ctx.fillStyle = "rgba(40,40,40,0.7)";
            ctx.fillRect(x - 2, y * s, 4, 4);
            if (rng.next() < 0.55) {
              const g = ctx.createLinearGradient(0, y * s, 0, y * s + s * (0.08 + rng.next() * 0.25));
              g.addColorStop(0, "rgba(118,58,26,0.55)");
              g.addColorStop(1, "rgba(118,58,26,0)");
              ctx.fillStyle = g;
              ctx.fillRect(x - 2, y * s, 4 + rng.next() * 3, s * 0.33);
            }
          }
        }
        streaks(ctx, s, rng, 26, "rgba(50,46,42,1)", 0.28);
        grain(ctx, s, rng, 12);
      },
      (ctx, s) => {
        ribs(ctx, s, "#e0e0e0", "#303030");
        ctx.fillStyle = "#202020";
        ctx.fillRect(0, s * 0.5 - 2, s, 3);
      },
      5,
      (ctx, s, rng) => {
        ctx.fillStyle = "#8a8a8a";
        ctx.fillRect(0, 0, s, s);
        streaks(ctx, s, rng, 26, "rgba(210,210,210,1)", 0.5);
      },
    );
  }

  /** Industrial steel-framed glazing (1.2 m): 2×3 panes, dirty glass, grey mullions. */
  glazing() {
    const frames = (ctx: CanvasRenderingContext2D, s: number, col: string) => {
      ctx.fillStyle = col;
      const t = s * 0.045;
      for (let i = 0; i <= 2; i++) ctx.fillRect((i * s) / 2 - t / 2, 0, t, s);
      for (let j = 0; j <= 3; j++) ctx.fillRect(0, (j * s) / 3 - t / 2, s, t);
    };
    return this.build(
      "glazing",
      256,
      (ctx, s, rng) => {
        const g = ctx.createLinearGradient(0, 0, 0, s);
        g.addColorStop(0, "#56657a");
        g.addColorStop(1, "#2c3440");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 12, "rgba(150,140,120,1)", 0.25, 0.04, 0.18); // grime
        // A few panes broken / boarded (dark).
        for (let k = 0; k < 2; k++) {
          if (rng.next() < 0.5) continue;
          const i = rng.int(0, 2),
            j = rng.int(0, 3);
          ctx.fillStyle = "rgba(14,16,18,0.85)";
          ctx.fillRect((i * s) / 2, (j * s) / 3, s / 2, s / 3);
        }
        frames(ctx, s, "#3b3f43");
        grain(ctx, s, rng, 10);
      },
      (ctx, s) => frames(ctx, s, "#dcdcdc"),
      3,
      (ctx, s, rng) => {
        ctx.fillStyle = "#1c1c1c"; // glass is glossy
        ctx.fillRect(0, 0, s, s);
        blotches(ctx, s, rng, 12, "rgba(170,170,170,1)", 0.5, 0.04, 0.18);
        frames(ctx, s, "#9a9a9a");
      },
    );
  }

  /** Running-bond brick (1.35 m = 6 bricks × 18 courses), sooted. */
  brick() {
    const COLS = 6,
      ROWS = 18;
    const bricks = (ctx: CanvasRenderingContext2D, s: number, paint: (x: number, y: number, w: number, h: number) => void) => {
      const bw = s / COLS,
        bh = s / ROWS,
        m = Math.max(1, s * 0.006);
      for (let r = 0; r < ROWS; r++) {
        const off = r % 2 ? bw / 2 : 0;
        for (let c = -1; c <= COLS; c++) {
          const x = c * bw + off;
          if (x + bw < 0 || x > s) continue;
          paint(x + m, r * bh + m, bw - 2 * m, bh - 2 * m);
        }
      }
    };
    return this.build(
      "brick",
      512,
      (ctx, s, rng) => {
        ctx.fillStyle = "#8d877d"; // mortar
        ctx.fillRect(0, 0, s, s);
        bricks(ctx, s, (x, y, w, h) => {
          const v = rng.int(-22, 22);
          const burnt = rng.next() < 0.12 ? -35 : 0;
          ctx.fillStyle = `rgb(${138 + v + burnt},${66 + v * 0.6 + burnt * 0.5},${48 + v * 0.4 + burnt * 0.4})`;
          ctx.fillRect(x, y, w, h);
        });
        blotches(ctx, s, rng, 22, "rgba(24,20,18,1)", 0.22, 0.04, 0.2); // soot
        blotches(ctx, s, rng, 8, "rgba(210,205,195,1)", 0.12, 0.05, 0.2); // efflorescence
        streaks(ctx, s, rng, 14, "rgba(30,26,24,1)", 0.25);
        speckle(ctx, s, rng, 900, ["rgba(40,30,26,0.4)", "rgba(190,150,130,0.3)"]);
        grain(ctx, s, rng, 16);
      },
      (ctx, s) => {
        ctx.fillStyle = "#303030";
        ctx.fillRect(0, 0, s, s);
        bricks(ctx, s, (x, y, w, h) => {
          ctx.fillStyle = "#c8c8c8";
          ctx.fillRect(x, y, w, h);
        });
      },
      3,
    );
  }

  /** Distant office/industrial facade (12 m: 4 bays × 4 floors), concrete + glass. */
  facade() {
    return this.build("facade", 512, (ctx, s, rng) => {
      ctx.fillStyle = "#9a948b";
      ctx.fillRect(0, 0, s, s);
      blotches(ctx, s, rng, 14, "rgba(60,58,54,1)", 0.2, 0.08, 0.3);
      const bay = s / 4;
      for (let f = 0; f < 4; f++) {
        // Floor slab line.
        ctx.fillStyle = "rgba(60,58,55,0.55)";
        ctx.fillRect(0, f * bay + bay * 0.86, s, bay * 0.05);
        for (let b = 0; b < 4; b++) {
          const x = b * bay + bay * 0.14,
            y = f * bay + bay * 0.2,
            w = bay * 0.72,
            hgt = bay * 0.56;
          const lit = rng.next() < 0.18;
          const g = ctx.createLinearGradient(0, y, 0, y + hgt);
          g.addColorStop(0, lit ? "#c9b891" : "#5b6a7c");
          g.addColorStop(1, lit ? "#a8936a" : "#303a46");
          ctx.fillStyle = g;
          ctx.fillRect(x, y, w, hgt);
          ctx.fillStyle = "rgba(30,32,35,0.8)";
          ctx.fillRect(x + w / 2 - 1.5, y, 3, hgt);
        }
      }
      streaks(ctx, s, rng, 20, "rgba(40,38,36,1)", 0.3);
      grain(ctx, s, rng, 12);
    });
  }

  /**
   * HARBOR paving: pale lavender-grey slabs (4 × 4 per 8.8 m repeat, 2.2 m each) with seams, hairline
   * cracks, orange rust stains and tufts of weeds. `base` (a tinted photo set) gives the soft mottling.
   */
  paving(base: TextureSet | null) {
    return this.build(base ? "paving:photo" : "paving:flat", 1024, (ctx, s, rng) => {
      const n = 4,
        cell = s / n;
      const img = base?.map.image as CanvasImageSource | undefined;
      if (img) ctx.drawImage(img, 0, 0, s, s);
      else {
        ctx.fillStyle = "#b9b6c0";
        ctx.fillRect(0, 0, s, s);
      }
      // Every slab a slightly different tone, edges a touch lighter on the sunny side.
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const v = rng.int(-9, 9);
          ctx.fillStyle = v > 0 ? `rgba(255,250,255,${(v * 0.012).toFixed(3)})` : `rgba(48,42,62,${(-v * 0.014).toFixed(3)})`;
          ctx.fillRect(i * cell, j * cell, cell, cell);
        }
      blotches(ctx, s, rng, 24, "rgba(74,68,84,1)", 0.13, 0.02, 0.09); // grime
      blotches(ctx, s, rng, 10, "rgba(196,108,54,1)", 0.3, 0.012, 0.045); // rust stains
      cracks(ctx, s, new Rng(31337), 11, "rgba(54,50,64,0.85)", 1.8);
      speckle(ctx, s, rng, 700, ["rgba(70,66,80,0.28)", "rgba(240,236,244,0.3)"]);
      // Seams: a dark joint with a light lip.
      for (let k = 0; k <= n; k++) {
        const p = k * cell;
        ctx.fillStyle = "rgba(255,252,255,0.22)";
        ctx.fillRect(p + 2, 0, 3, s);
        ctx.fillRect(0, p + 2, s, 3);
        ctx.fillStyle = "rgba(58,54,70,0.9)";
        ctx.fillRect(p - 2, 0, 5, s);
        ctx.fillRect(0, p - 2, s, 5);
      }
      // Weeds pushing up through the joints.
      const tuft = (x: number, y: number) => {
        for (let b = 0; b < 8; b++) {
          const a = -Math.PI / 2 + (rng.next() - 0.5) * 1.9;
          const len = 14 + rng.next() * 18;
          ctx.strokeStyle = b % 3 === 0 ? "#86c452" : b % 3 === 1 ? "#5d9a3a" : "#74b048";
          ctx.lineWidth = 2.6 + rng.next() * 1.6;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
          ctx.stroke();
        }
      };
      for (let k = 0; k < 9; k++) tuft(rng.int(0, n) * cell + (rng.next() < 0.5 ? 0 : rng.next() * cell), rng.int(0, n) * cell + (rng.next() < 0.5 ? rng.next() * cell : 0));
      grain(ctx, s, rng, 9);
    });
  }

  private atlas: THREE.Texture | null = null;

  /**
   * Floor decal atlas: 4×2 cells of 256 px (RGB albedo, A coverage).
   * Cell order matches DECAL_CELLS in MapView.
   */
  decalAtlas(): THREE.Texture {
    if (this.atlas) return this.atlas;
    const C = 256;
    const cv = document.createElement("canvas");
    cv.width = C * 4;
    cv.height = C * 4;
    const ctx = cv.getContext("2d")!;
    const rng = new Rng(9001);
    const cell = (i: number, paint: (cx: number, cy: number) => void) => {
      const col = i % 4,
        row = Math.floor(i / 4);
      ctx.save();
      ctx.translate(col * C, (3 - row) * C); // canvas is flipped on upload: row 0 = bottom
      ctx.beginPath();
      ctx.rect(0, 0, C, C);
      ctx.clip();
      paint(C / 2, C / 2);
      ctx.restore();
    };
    const softBlob = (cx: number, cy: number, r: number, col: string, a: number, n: number) => {
      for (let k = 0; k < n; k++) {
        const x = cx + (rng.next() - 0.5) * r * 0.6,
          y = cy + (rng.next() - 0.5) * r * 0.6,
          rr = r * (0.25 + rng.next() * 0.45);
        const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
        g.addColorStop(0, col.replace("A", String(a)));
        g.addColorStop(0.6, col.replace("A", String(a * 0.7)));
        g.addColorStop(1, col.replace("A", "0"));
        ctx.fillStyle = g;
        ctx.fillRect(x - rr, y - rr, rr * 2, rr * 2);
      }
    };
    // 0 oil stain: dark core, brown halo, faint sheen.
    cell(0, (cx, cy) => {
      softBlob(cx, cy, C * 0.42, "rgba(52,38,26,A)", 0.35, 10);
      softBlob(cx, cy, C * 0.28, "rgba(12,10,9,A)", 0.55, 8);
      softBlob(cx, cy, C * 0.16, "rgba(40,46,58,A)", 0.25, 3);
    });
    // 1 crack network.
    cell(1, (cx, cy) => {
      ctx.strokeStyle = "rgba(14,13,12,0.85)";
      ctx.lineCap = "round";
      const branch = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let k = 0; k < len; k++) {
          a += (rng.next() - 0.5) * 0.9;
          x += Math.cos(a) * 5;
          y += Math.sin(a) * 5;
          ctx.lineTo(x, y);
          if (depth < 2 && rng.next() < 0.07) branch(x, y, a + (rng.next() < 0.5 ? -1 : 1) * 0.8, len * 0.4, w * 0.6, depth + 1);
        }
        ctx.stroke();
      };
      for (let k = 0; k < 3; k++) branch(cx, cy, rng.next() * Math.PI * 2, 18, 2.2, 0);
      softBlob(cx, cy, C * 0.3, "rgba(30,28,26,A)", 0.15, 4);
    });
    // 2 drain grate.
    cell(2, () => {
      ctx.fillStyle = "rgba(70,72,74,1)";
      ctx.fillRect(16, 16, C - 32, C - 32);
      ctx.fillStyle = "rgba(6,6,7,1)";
      ctx.fillRect(34, 34, C - 68, C - 68);
      ctx.fillStyle = "rgba(88,90,92,1)";
      for (let k = 0; k < 9; k++) ctx.fillRect(40 + k * 21, 34, 9, C - 68);
      ctx.fillStyle = "rgba(70,40,24,0.5)";
      ctx.fillRect(16, C - 40, C - 32, 24);
      ctx.strokeStyle = "rgba(20,20,20,0.6)";
      ctx.lineWidth = 6;
      ctx.strokeRect(16, 16, C - 32, C - 32);
    });
    // 3 painted line: white (tinted per instance), worn.
    cell(3, () => {
      ctx.fillStyle = "rgba(235,235,235,0.9)";
      ctx.fillRect(28, 0, C - 56, C);
      ctx.globalCompositeOperation = "destination-out";
      for (let k = 0; k < 140; k++) {
        ctx.fillStyle = `rgba(0,0,0,${0.3 + rng.next() * 0.6})`;
        ctx.beginPath();
        ctx.ellipse(rng.next() * C, rng.next() * C, 3 + rng.next() * 16, 1 + rng.next() * 5, rng.next() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    });
    // 4 puddle: dark water body (reflections come from low roughness).
    cell(4, (cx, cy) => {
      // Organic outline: a random walk of overlapping blobs, then thresholded.
      let x = cx,
        y = cy;
      for (let k = 0; k < 40; k++) {
        x += (rng.next() - 0.5) * C * 0.14;
        y += (rng.next() - 0.5) * C * 0.14;
        if (Math.hypot(x - cx, y - cy) > C * 0.25) {
          x = cx + (x - cx) * 0.55;
          y = cy + (y - cy) * 0.55;
        }
        const rr = C * (0.07 + rng.next() * 0.1);
        const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
        g.addColorStop(0, "rgba(46,47,49,0.9)");
        g.addColorStop(1, "rgba(46,47,49,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x - rr, y - rr, rr * 2, rr * 2);
      }
      // Water has a defined edge: remap coverage through a narrow ramp.
      const tf = ctx.getTransform(); // image data ignores the cell transform
      const img = ctx.getImageData(tf.e, tf.f, C, C);
      const d = img.data;
      for (let i = 3; i < d.length; i += 4) {
        const t = Math.min(1, Math.max(0, (d[i] / 255 - 0.22) / 0.12));
        d[i] = Math.round(t * t * (3 - 2 * t) * 175); // concrete shows through the water
      }
      ctx.putImageData(img, tf.e, tf.f);
      ctx.globalCompositeOperation = "destination-over";
      softBlob(cx, cy, C * 0.46, "rgba(40,36,32,A)", 0.3, 6); // damp rim under the water
      ctx.globalCompositeOperation = "source-over";
    });
    // 5 tyre marks: two treaded strips along the cell's length.
    cell(5, () => {
      for (const x of [52, C - 92]) {
        const g = ctx.createLinearGradient(0, 0, 0, C);
        g.addColorStop(0, "rgba(14,13,12,0)");
        g.addColorStop(0.15, "rgba(14,13,12,0.6)");
        g.addColorStop(0.85, "rgba(14,13,12,0.6)");
        g.addColorStop(1, "rgba(14,13,12,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x, 0, 40, C);
        ctx.globalCompositeOperation = "destination-out";
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        for (let y = 0; y < C; y += 10) ctx.fillRect(x + 6, y, 28, 4);
        ctx.globalCompositeOperation = "source-over";
      }
    });
    // 6 scorch mark: soot with a burnt core.
    cell(6, (cx, cy) => {
      softBlob(cx, cy, C * 0.45, "rgba(18,16,15,A)", 0.5, 12);
      softBlob(cx, cy, C * 0.18, "rgba(5,5,5,A)", 0.7, 5);
      ctx.strokeStyle = "rgba(10,10,10,0.35)";
      for (let k = 0; k < 26; k++) {
        const a = rng.next() * Math.PI * 2;
        ctx.lineWidth = 1 + rng.next() * 3;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * C * 0.12, cy + Math.sin(a) * C * 0.12);
        ctx.lineTo(cx + Math.cos(a) * C * (0.3 + rng.next() * 0.18), cy + Math.sin(a) * C * (0.3 + rng.next() * 0.18));
        ctx.stroke();
      }
    });
    // 7 manhole cover: cast iron with a cross-hatched pattern.
    cell(7, (cx, cy) => {
      const r = C * 0.46;
      ctx.fillStyle = "rgba(44,44,46,1)";
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "rgba(30,30,32,1)";
      ctx.fillRect(0, 0, C, C);
      ctx.fillStyle = "rgba(78,76,74,1)";
      for (let k = 0; k < C; k += 16) {
        ctx.fillRect(k, 0, 6, C);
        ctx.fillRect(0, k, C, 6);
      }
      ctx.restore();
      ctx.strokeStyle = "rgba(90,52,30,0.55)";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.93, 0, Math.PI * 2);
      ctx.stroke();
    });
    // Worn spray-paint stencil: drawn at half width so a 2:1 decal restores the proportions.
    const stencil = (text: string) => (cx: number, cy: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(0.5, 1);
      ctx.fillStyle = "rgba(236,234,226,0.92)";
      ctx.font = `900 ${C * 0.78}px "Chakra Petch", "Arial Black", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, -C * 0.42, C * 0.04);
      // Chevrons ».
      ctx.lineWidth = C * 0.1;
      ctx.strokeStyle = "rgba(236,234,226,0.92)";
      ctx.lineJoin = "miter";
      for (const ox of [C * 0.28, C * 0.62]) {
        ctx.beginPath();
        ctx.moveTo(ox - C * 0.12, -C * 0.24);
        ctx.lineTo(ox + C * 0.1, 0);
        ctx.lineTo(ox - C * 0.12, C * 0.24);
        ctx.stroke();
      }
      ctx.restore();
      // Wear: knock holes in the paint.
      ctx.globalCompositeOperation = "destination-out";
      for (let k = 0; k < 220; k++) {
        ctx.fillStyle = `rgba(0,0,0,${0.25 + rng.next() * 0.6})`;
        ctx.beginPath();
        ctx.ellipse(rng.next() * C, rng.next() * C, 2 + rng.next() * 9, 1 + rng.next() * 4, rng.next() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    };
    cell(8, stencil("A"));
    cell(9, stencil("B"));
    // 10 floor arrow (painted, worn).
    cell(10, (cx, cy) => {
      ctx.fillStyle = "rgba(236,232,220,0.9)";
      ctx.beginPath();
      ctx.moveTo(cx, cy - C * 0.42);
      ctx.lineTo(cx + C * 0.26, cy - C * 0.08);
      ctx.lineTo(cx + C * 0.09, cy - C * 0.08);
      ctx.lineTo(cx + C * 0.09, cy + C * 0.42);
      ctx.lineTo(cx - C * 0.09, cy + C * 0.42);
      ctx.lineTo(cx - C * 0.09, cy - C * 0.08);
      ctx.lineTo(cx - C * 0.26, cy - C * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.globalCompositeOperation = "destination-out";
      for (let k = 0; k < 90; k++) {
        ctx.fillStyle = `rgba(0,0,0,${0.3 + rng.next() * 0.6})`;
        ctx.fillRect(rng.next() * C, rng.next() * C, 2 + rng.next() * 10, 1 + rng.next() * 5);
      }
      ctx.globalCompositeOperation = "source-over";
    });
    // 11 wall grime: soot and rain runs from a ledge (used vertically).
    cell(11, () => {
      for (let k = 0; k < 60; k++) {
        const x = rng.next() * C;
        const len = C * (0.3 + rng.next() * 0.7);
        const g = ctx.createLinearGradient(0, 0, 0, len);
        g.addColorStop(0, "rgba(22,20,18,0.55)");
        g.addColorStop(1, "rgba(22,20,18,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x, 0, 2 + rng.next() * 10, len);
      }
    });
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.anisotropy;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    this.atlas = tex;
    return tex;
  }
}
