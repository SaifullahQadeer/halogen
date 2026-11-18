import * as THREE from "three";
import type { MapDef } from "@halogen/shared";

/**
 * Forest of scanned firs (Poly Haven fir_tree_01, CC0) drawn as impostors:
 * each tree was rendered from VIEWS sides by /tools/trees.html into a colour
 * atlas and a normal + coverage atlas. In game every tree is one camera-facing
 * quad (2 triangles) that picks the baked view nearest the camera's direction
 * and is lit by the sun through the baked normals. All trees: one draw call.
 */
export const TREE_ATLAS = { views: 8, cellW: 256, cellH: 512 };

interface Manifest {
  views: number;
  /** Per tree variant: baked frame width/height in metres (tree base at the bottom edge). */
  frames: { w: number; h: number }[];
}

export class TreeLibrary {
  static albedo: THREE.Texture | null = null;
  static normals: THREE.Texture | null = null;
  static manifest: Manifest | null = null;

  static async load() {
    if (TreeLibrary.manifest) return;
    const base = import.meta.env.BASE_URL;
    try {
      const loader = new THREE.TextureLoader();
      const [albedo, normals, manifest] = await Promise.all([
        loader.loadAsync(`${base}textures/fir_atlas_albedo.webp`),
        loader.loadAsync(`${base}textures/fir_atlas_nm.webp`),
        fetch(`${base}models/fir_atlas.json`).then((r) => (r.ok ? (r.json() as Promise<Manifest>) : Promise.reject(new Error(String(r.status))))),
      ]);
      albedo.colorSpace = THREE.SRGBColorSpace;
      normals.colorSpace = THREE.NoColorSpace;
      for (const t of [albedo, normals]) {
        t.anisotropy = 4;
        t.minFilter = THREE.LinearMipmapLinearFilter;
      }
      Object.assign(TreeLibrary, { albedo, normals, manifest });
    } catch (err) {
      console.warn("[trees] fir atlas unavailable, no forest", err);
    }
  }
}

/** Instanced impostor forest for `map.trees`, or null when there are none / the atlas is missing. */
export const buildForest = (map: MapDef, sunDir: THREE.Vector3, sunColor: THREE.Color): THREE.Mesh | null => {
  const trees = map.trees ?? [];
  const { albedo, normals, manifest } = TreeLibrary;
  if (!trees.length || !albedo || !normals || !manifest) return null;
  const quad = new THREE.PlaneGeometry(1, 1);
  quad.translate(0, 0.5, 0);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = quad.index;
  geo.setAttribute("position", quad.getAttribute("position"));
  const pos = new Float32Array(trees.length * 4);
  const vars = new Float32Array(trees.length * 2);
  const n = manifest.frames.length;
  // Deterministic variety: variant and yaw from the position.
  trees.forEach((t, i) => {
    pos.set([t.pos[0], t.pos[1], t.pos[2], t.height], i * 4);
    const h = Math.abs(Math.sin(t.pos[0] * 12.9898 + t.pos[2] * 78.233) * 43758.5453) % 1;
    vars.set([Math.floor(h * n) % n, h * Math.PI * 2 * 7], i * 2);
  });
  geo.setAttribute("iPos", new THREE.InstancedBufferAttribute(pos, 4));
  geo.setAttribute("iVar", new THREE.InstancedBufferAttribute(vars, 2));
  geo.instanceCount = trees.length;
  const frames = manifest.frames.map((f) => new THREE.Vector2(f.w, f.h));
  const rows = n;
  const mat = new THREE.ShaderMaterial({
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uAlbedo: { value: albedo },
        uNormals: { value: normals },
        uFrames: { value: frames },
        uSunDir: { value: sunDir.clone().normalize() },
        // three's Lambert: albedo × E / π × π cancels; light intensity carries over directly.
        uSun: { value: sunColor.clone().multiplyScalar(0.62) },
        uAmbient: { value: new THREE.Color(0.36, 0.41, 0.46) },
      },
    ]),
    defines: { VIEWS: manifest.views.toFixed(1), ROWS: rows.toFixed(1), NTREES: n },
    vertexShader: /* glsl */ `
      #include <common>
      #include <fog_pars_vertex>
      attribute vec4 iPos;  // base xyz, height
      attribute vec2 iVar;  // variant, yaw
      uniform vec2 uFrames[NTREES];
      varying vec2 vUv;
      varying vec3 vRight;
      varying vec3 vDir;
      void main() {
        int t = int(iVar.x + 0.5);
        vec2 f = uFrames[t];
        float s = iPos.w / f.y;
        vec3 toCam = cameraPosition - iPos.xyz;
        toCam.y = 0.0;
        toCam = normalize(toCam);
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        vec3 world = iPos.xyz + right * position.x * f.x * s + vec3(0.0, position.y * f.y * s, 0.0);
        // Baked view nearest the camera, in the tree's own (yawed) frame.
        float local = atan(toCam.x, toCam.z) - iVar.y;
        float view = mod(floor(local / PI2 * VIEWS + 0.5), VIEWS);
        float theta = view / VIEWS * PI2 + iVar.y;
        vDir = vec3(sin(theta), 0.0, cos(theta));
        vRight = vec3(cos(theta), 0.0, -sin(theta));
        float u = clamp(position.x + 0.5, 0.004, 0.996);
        vUv = vec2((view + u) / VIEWS, 1.0 - (float(t) + 1.0 - clamp(position.y, 0.002, 0.998)) / ROWS);
        vec4 mvPosition = viewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <fog_pars_fragment>
      uniform sampler2D uAlbedo, uNormals;
      uniform vec3 uSunDir, uSun, uAmbient;
      varying vec2 vUv;
      varying vec3 vRight;
      varying vec3 vDir;
      void main() {
        vec4 nm = texture2D(uNormals, vUv);
        if (nm.b < 0.5) discard;
        vec2 nxy = nm.rg * 2.0 - 1.0;
        vec3 N = normalize(nxy.x * vRight + vec3(0.0, nxy.y, 0.0) + sqrt(max(0.0, 1.0 - dot(nxy, nxy))) * vDir);
        // The scan's albedo reads pale and olive under the game's grade; deepen it to the
        // dark conifer green of the photographed forest.
        vec3 albedo = texture2D(uAlbedo, vUv).rgb * vec3(0.5, 0.62, 0.5);
        // Inner crown is shadowed by the outer needles (darker toward the trunk axis and the base).
        albedo *= mix(0.55, 1.0, smoothstep(0.0, 0.6, abs(nxy.x) + nxy.y * 0.4 + 0.3));
        // Wrapped diffuse: needles scatter light through the crown.
        float d = max(dot(N, uSunDir) * 0.7 + 0.3, 0.0);
        gl_FragColor = vec4(albedo * (uAmbient + uSun * d), 1.0);
        #include <fog_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.name = "env:forest";
  // FX layer (GameRenderer.FX_LAYER = 1): alpha-cut quads stay out of the opaque depth pre-pass.
  mesh.layers.set(1);
  return mesh;
};
