import * as THREE from "three";

/**
 * Photographic backdrop from a Poly Haven HDRI (CC0, tonemapped): a
 * high-resolution horizon band (source elevation BAND_BOTTOM..BAND_TOP) over a
 * low-resolution full dome, built by apps/client/scripts/polyhaven/backdrop.py.
 * Drawn on the sky sphere instead of the procedural sky. The photo's horizon
 * is lifted by `lift` so its mountains rise above the arena's cliffs, and
 * turned so the photographed sun sits at the map's sun azimuth.
 */
const BAND_TOP = 34;
const BAND_BOTTOM = -6;

interface BackdropSource {
  /** Photographed sun position in the equirect image (u from the left, 0..1). */
  sunU: number;
}
const SOURCES: Record<string, BackdropSource> = {
  alps_field: { sunU: 0.6 },
};

export class BackdropLibrary {
  private static textures = new Map<string, { band: THREE.Texture; dome: THREE.Texture }>();

  /** Load every backdrop during the loading screen (missing files: procedural sky). */
  static async load() {
    const loader = new THREE.TextureLoader();
    const base = `${import.meta.env.BASE_URL}textures/backdrop_`;
    await Promise.all(
      Object.keys(SOURCES).map(async (id) => {
        try {
          const [band, dome] = await Promise.all([loader.loadAsync(`${base}${id}_band.jpg`), loader.loadAsync(`${base}${id}_dome.jpg`)]);
          for (const t of [band, dome]) {
            t.colorSpace = THREE.SRGBColorSpace;
            t.wrapS = THREE.RepeatWrapping;
            t.wrapT = THREE.ClampToEdgeWrapping;
            // Always magnified on screen, and mips would seam at the azimuth wrap.
            t.generateMipmaps = false;
            t.minFilter = THREE.LinearFilter;
          }
          BackdropLibrary.textures.set(id, { band, dome });
        } catch (err) {
          console.warn(`[backdrop] ${id} unavailable`, err);
        }
      }),
    );
  }

  /** Sky-sphere material for backdrop `id`, or null if it isn't loaded. */
  static material(id: string, sunDir: THREE.Vector3, liftDeg = 8, gain = 1): THREE.ShaderMaterial | null {
    const tex = BackdropLibrary.textures.get(id);
    if (!tex) return null;
    // three's equirect convention: u = atan(z, x) / 2π + 0.5.
    const sunU = Math.atan2(sunDir.z, sunDir.x) / (Math.PI * 2) + 0.5;
    return new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uBand: { value: tex.band },
        uDome: { value: tex.dome },
        uYaw: { value: SOURCES[id].sunU - sunU },
        uLift: { value: THREE.MathUtils.degToRad(liftDeg) },
        uGain: { value: gain },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        #include <common>
        uniform sampler2D uBand, uDome;
        uniform float uYaw, uLift, uGain;
        varying vec3 vDir;
        const float BT = ${((BAND_TOP * Math.PI) / 180).toFixed(6)};
        const float BB = ${((BAND_BOTTOM * Math.PI) / 180).toFixed(6)};
        void main() {
          vec3 d = normalize(vDir);
          float e = asin(clamp(d.y, -1.0, 1.0));
          // Lift the photo's horizon; below it, stretch the near ground (hidden by the cliffs).
          float es = e >= uLift ? (e - uLift) * (PI_HALF / (PI_HALF - uLift)) : (e - uLift) * 2.0;
          float u = atan(d.z, d.x) * RECIPROCAL_PI2 + 0.5 + uYaw;
          vec3 col = texture2D(uDome, vec2(u, clamp(0.5 + es / PI, 0.001, 0.999))).rgb;
          float bv = (es - BB) / (BT - BB);
          if (bv > 0.0 && bv < 1.0) {
            vec3 band = texture2D(uBand, vec2(u, bv)).rgb;
            col = mix(col, band, smoothstep(1.0, 0.92, bv) * smoothstep(0.0, 0.08, bv));
          }
          gl_FragColor = vec4(col * uGain, 1.0);
          #include <colorspace_fragment>
        }`,
    });
  }
}
