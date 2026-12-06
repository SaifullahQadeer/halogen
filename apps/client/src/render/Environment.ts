import * as THREE from "three";
import { Rng, type MapDef } from "@halogen/shared";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { worldNoise } from "./Materials";
import { worldUvBox } from "./MapView";
import type { TextureLibrary } from "./Textures";
import { BackdropLibrary } from "./Backdrop";
import { buildForest } from "./Trees";

/** Late-afternoon palette: clear blue overhead, warm haze at the horizon. */
export const SKY = {
  zenith: new THREE.Color(0x2b60b6),
  horizon: new THREE.Color(0xc6d5e4),
  ground: new THREE.Color(0x6a6258),
  sun: new THREE.Color(0xfff3e2),
  fog: new THREE.Color(0xbccbd9),
};

const skyMaterial = (sunDir: THREE.Vector3) =>
  new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: { value: SKY.zenith },
      uHorizon: { value: SKY.horizon },
      uGround: { value: SKY.ground },
      uSun: { value: SKY.sun },
      uSunDir: { value: sunDir.clone().normalize() },
      uNoise: { value: worldNoise() },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith, uHorizon, uGround, uSun, uSunDir;
      uniform sampler2D uNoise;
      uniform float uTime;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 sunDir = normalize(uSunDir);
        vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
        col = mix(col, uGround, smoothstep(0.0, -0.12, h));
        float s = max(dot(d, sunDir), 0.0);
        col += uSun * pow(s, 24.0) * 0.55;          // glow
        col += vec3(1.0, 0.75, 0.5) * pow(s, 4.0) * 0.14 * (1.0 - clamp(h * 2.0, 0.0, 1.0));
        // Cloud deck: 4-octave fBm from a tileable noise texture projected on a
        // virtual plane, drifting slowly. (Blurred value noise has a narrow
        // distribution, so coverage works on a z-score.)
        float cover = 0.0;
        if (h > 0.0) {
          vec2 p = d.xz / (h + 0.1) * vec2(0.07, 0.15) + vec2(uTime * 0.0012, uTime * 0.0004);
          float n = texture2D(uNoise, p).r * 0.5
                  + texture2D(uNoise, p * 2.13 + 0.37).r * 0.27
                  + texture2D(uNoise, p * 4.71 + 0.71).r * 0.15
                  + texture2D(uNoise, p * 9.37 + 0.19).r * 0.04;
          float z = (n - 0.5) * 17.5;
          cover = smoothstep(0.0, 2.4, z) * smoothstep(0.015, 0.2, h);
          float lit = 0.35 + 0.65 * pow(s, 2.0);
          vec3 shade = vec3(0.5, 0.53, 0.6);
          vec3 glow = vec3(1.08, 0.98, 0.86);
          vec3 cloud = mix(shade, glow, lit) * mix(1.2, 0.7, smoothstep(0.5, 1.0, cover));
          // Thin edges catch the light (silver lining).
          cloud += glow * pow(s, 6.0) * (1.0 - cover) * 0.8;
          col = mix(col, cloud, cover * 0.88);
        }
        // Sun disc, dimmed behind cloud.
        col += uSun * pow(s, 900.0) * 6.0 * (1.0 - cover * 0.9);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });

export interface EnvironmentRig {
  /** Everything this rig added to the scene (remove + dispose to unload). */
  root: THREE.Group;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  sky: THREE.Mesh;
  /** Distant smoke plumes (transparent: keep on the FX layer). */
  plumes: THREE.Mesh;
  envMap: THREE.Texture;
  /** Drift clouds and smoke. */
  update(time: number): void;
}

/** Sky dome, sun/fill lights, fog, PMREM reflections and distant skyline. */
export const buildEnvironment = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, map: MapDef, tex: TextureLibrary): EnvironmentRig => {
  const root = new THREE.Group();
  root.name = "env";
  scene.add(root);
  const sunDir = new THREE.Vector3(map.sunDir.x, map.sunDir.y, map.sunDir.z).normalize();
  // Wild maps: a photographed mountain valley; otherwise the procedural sky.
  const photo = map.theme === "wild" ? BackdropLibrary.material("alps_field", sunDir) : null;
  const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), photo ?? skyMaterial(sunDir));
  sky.frustumCulled = false;
  // Drawn after opaque geometry: at depth 1.0 it only shades uncovered pixels (early-Z).
  sky.renderOrder = 1000;
  root.add(sky);

  // Reflection environment generated from the sky itself.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMaterial(sunDir)));
  const envMap = pmrem.fromScene(envScene, 0.02).texture;
  pmrem.dispose();
  scene.environment = envMap;
  // Sky light (diffuse + reflections) from the probe; the baked field occludes it.
  scene.environmentIntensity = 1.35;

  // Aerial perspective for the distant district only; the arena stays clear.
  scene.fog = new THREE.Fog(SKY.fog, 150, 900);

  // Fill + warm ground bounce (a cheap stand-in for global illumination).
  const hemi = new THREE.HemisphereLight(0xdbe8ff, 0xc9b496, 1.6);
  root.add(hemi);

  // ~3:1 sun-to-sky ratio: shaped light without crushed shadows.
  const sun = new THREE.DirectionalLight(0xfff0dc, 3.1);
  sun.position.copy(sunDir).multiplyScalar(90);
  sun.target.position.set(0, 0, 0);
  const sc = sun.shadow.camera;
  const half = map.halfSize + 6;
  sc.left = -half;
  sc.right = half;
  sc.top = half;
  sc.bottom = -half;
  sc.near = 10;
  sc.far = 200;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.035;
  root.add(sun, sun.target);

  // Mesh maps are closed arenas: nothing is built outside their walls (just the sky).
  const plumes = map.mesh ? buildSkyline(new THREE.Group(), map, tex) : map.theme === "wild" ? buildWilds(root, map, sunDir, sun.color.clone().multiplyScalar(sun.intensity)) : buildSkyline(root, map, tex);
  const skyU = (sky.material as THREE.ShaderMaterial).uniforms;
  const plumeU = (plumes.material as THREE.ShaderMaterial).uniforms;
  return {
    root,
    sun,
    hemi,
    sky,
    plumes,
    envMap,
    update(time: number) {
      if (skyU.uTime) skyU.uTime.value = time;
      plumeU.uTime.value = time;
    },
  };
};

/**
 * Smoke rising from the skyline stacks: one instanced draw of tall,
 * cylindrically-billboarded quads, bent downwind, with scrolling noise.
 */
const buildPlumes = (tops: THREE.Vector4[]): THREE.Mesh => {
  const quad = new THREE.PlaneGeometry(1, 1, 1, 10);
  quad.translate(0, 0.5, 0);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = quad.index;
  geo.setAttribute("position", quad.getAttribute("position"));
  geo.setAttribute("uv", quad.getAttribute("uv"));
  const data = new Float32Array(tops.length * 4);
  tops.forEach((t, i) => t.toArray(data, i * 4));
  geo.setAttribute("iPlume", new THREE.InstancedBufferAttribute(data, 4));
  geo.instanceCount = tops.length;
  const fog = new THREE.Color(SKY.fog);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uNoise: { value: worldNoise() },
      uTime: { value: 0 },
      uWind: { value: new THREE.Vector2(0.42, 0.16) },
      uShade: { value: new THREE.Color(0.2, 0.19, 0.18) },
      uLit: { value: new THREE.Color(0.66, 0.63, 0.6) },
      uFogColor: { value: fog },
    },
    vertexShader: /* glsl */ `
      attribute vec4 iPlume; // stack top xyz, plume height
      uniform vec2 uWind;
      varying vec2 vUv;
      varying float vSeed;
      varying float vDepth;
      void main() {
        vUv = uv;
        vSeed = fract(iPlume.x * 0.137 + iPlume.z * 0.071);
        float y = position.y;
        float H = iPlume.w;
        float width = H * (0.08 + 0.5 * y);
        vec3 c = iPlume.xyz + vec3(uWind.x, 0.0, uWind.y) * y * y * H + vec3(0.0, y * H, 0.0);
        vec3 toCam = cameraPosition - c;
        toCam.y = 0.0;
        toCam = normalize(toCam);
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        vec4 mv = viewMatrix * vec4(c + right * position.x * width, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoise;
      uniform float uTime;
      uniform vec3 uShade, uLit, uFogColor;
      varying vec2 vUv;
      varying float vSeed;
      varying float vDepth;
      void main() {
        float y = vUv.y;
        float x = vUv.x - 0.5;
        // Low frequency: the plume spans only ~9 noise texels, so it billows
        // instead of fizzing.
        vec2 p = vec2(x * 0.07, y * 0.14 - uTime * 0.004) + vSeed * 7.0;
        float n = texture2D(uNoise, p).r * 0.65 + texture2D(uNoise, p * 2.3 + 0.31).r * 0.35;
        float z = (n - 0.5) * 13.0;
        float edge = 1.0 - smoothstep(0.12, 0.48, abs(x + z * 0.04));
        float a = edge * smoothstep(0.0, 0.05, y) * (1.0 - smoothstep(0.45, 1.0, y)) * smoothstep(-2.6, 0.6, z) * 0.92;
        if (a < 0.004) discard;
        vec3 col = mix(uShade, uLit, 0.25 + 0.75 * y);
        col = mix(col, uFogColor, smoothstep(60.0, 300.0, vDepth) * 0.5);
        gl_FragColor = vec4(col, a);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.name = "env:plumes";
  return mesh;
};

/**
 * Industrial district beyond the arena walls: concrete buildings with
 * window-grid facades, flat roofs with plant rooms, and banded chimneys.
 * Buildings are merged into one draw call; stacks are instanced. Returns the
 * smoke plumes.
 */
const buildSkyline = (scene: THREE.Object3D, map: MapDef, tex: TextureLibrary): THREE.Mesh => {
  const rng = new Rng(2024);
  const FACADE_TILE = 12;
  const facade = tex.facade();
  const buildingMat = new THREE.MeshStandardMaterial({ map: facade.map, roughness: 0.86, metalness: 0.05 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x77716a, roughness: 0.95, metalness: 0 });
  const stackMat = new THREE.MeshStandardMaterial({ color: 0x8a847c, roughness: 0.9, metalness: 0 });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xa3432f, roughness: 0.8, metalness: 0 });
  const beacon = new THREE.MeshBasicMaterial({ color: 0xff4d3a, fog: false });
  const cyl = new THREE.CylinderGeometry(1, 1.15, 1, 16);
  const ring = new THREE.CylinderGeometry(1.02, 1.02, 1, 16, 1, true);
  const facades: THREE.BufferGeometry[] = [];
  const roofs: THREE.BufferGeometry[] = [];
  const stacks: THREE.Matrix4[] = [];
  const bands: THREE.Matrix4[] = [];
  const beacons: THREE.Matrix4[] = [];
  const tops: THREE.Vector4[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion();
  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  /** Box with facade UVs on the sides; roof/underside sample a plain wall texel. */
  const building = (w: number, h: number, d: number) => {
    const g = worldUvBox([w, h, d], FACADE_TILE);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 8; i < 16; i++) uv.setXY(i, 0.04, 0.97); // +y / -y faces
    return g;
  };
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2 + rng.range(-0.03, 0.03);
    const r = rng.range(map.halfSize + 55, map.halfSize + 170);
    // Whole floors (3 m) so the window grid ends cleanly under the roofline.
    const floors = Math.max(2, Math.round((rng.range(6, 18) * (r / 120)) / 3));
    const w = rng.range(10, 30),
      h = floors * 3,
      d = rng.range(8, 22);
    const x = Math.cos(a) * r,
      z = Math.sin(a) * r;
    q.setFromAxisAngle(up, -a);
    pos.set(x, h / 2 - 0.5, z);
    facades.push(building(w, h, d).applyMatrix4(m.compose(pos, q, one)));
    // Roof: parapet slab + a plant room or two.
    roofs.push(new THREE.BoxGeometry(w + 0.4, 0.5, d + 0.4).applyMatrix4(m.compose(pos.set(x, h - 0.25, z), q, one)));
    for (let k = 0, n = rng.int(1, 3); k < n; k++) {
      const pw = rng.range(2, 5),
        ph = rng.range(1.5, 3.5),
        pd = rng.range(2, 4);
      const ox = rng.range(-w / 3, w / 3),
        oz = rng.range(-d / 3, d / 3);
      const off = new THREE.Vector3(ox, 0, oz).applyQuaternion(q);
      roofs.push(new THREE.BoxGeometry(pw, ph, pd).applyMatrix4(m.compose(pos.set(x + off.x, h + ph / 2, z + off.z), q, one)));
    }
    if (rng.next() < 0.35) {
      const sh = rng.range(28, 55);
      const sr = rng.range(1.4, 2.6);
      const sx = x + rng.range(-4, 4),
        sz = z + rng.range(-4, 4);
      stacks.push(new THREE.Matrix4().compose(new THREE.Vector3(sx, sh / 2, sz), new THREE.Quaternion(), new THREE.Vector3(sr, sh, sr)));
      // Red/white aviation bands near the top.
      for (const f of [0.86, 0.94]) bands.push(new THREE.Matrix4().compose(new THREE.Vector3(sx, sh * f, sz), new THREE.Quaternion(), new THREE.Vector3(sr * 1.0, sh * 0.035, sr * 1.0)));
      beacons.push(new THREE.Matrix4().compose(new THREE.Vector3(sx, sh + 0.4, sz), new THREE.Quaternion(), new THREE.Vector3(0.9, 0.9, 0.9)));
      tops.push(new THREE.Vector4(sx, sh, sz, rng.range(48, 72)));
    }
  }
  const merged = (geos: THREE.BufferGeometry[], material: THREE.Material, name: string) => {
    const g = mergeGeometries(geos, false)!;
    for (const x of geos) x.dispose();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.matrixAutoUpdate = false;
    mesh.name = name;
    scene.add(mesh);
  };
  merged(facades, buildingMat, "skyline:buildings");
  merged(roofs.map((g) => g.toNonIndexed()), roofMat, "skyline:roofs");
  const inst = (g: THREE.BufferGeometry, material: THREE.Material, list: THREE.Matrix4[]) => {
    const im = new THREE.InstancedMesh(g, material, list.length);
    list.forEach((mm, i) => im.setMatrixAt(i, mm));
    im.instanceMatrix.needsUpdate = true;
    scene.add(im);
  };
  inst(cyl, stackMat, stacks);
  inst(ring, bandMat, bands);
  inst(new THREE.BoxGeometry(1, 1, 1), beacon, beacons);
  // Only the tallest few stacks are still working.
  tops.sort((a, b) => b.y - a.y);
  const plumes = buildPlumes(tops.slice(0, 5));
  scene.add(plumes);
  return plumes;
};

/**
 * Wild backdrop: the photographic valley (sky sphere, see Backdrop.ts) and
 * billboarded scanned firs from `map.trees` (Trees.ts). Returns an empty,
 * hidden plume mesh so the rig keeps one shape.
 */
const buildWilds = (scene: THREE.Object3D, map: MapDef, sunDir: THREE.Vector3, sunColor: THREE.Color): THREE.Mesh => {
  const forest = buildForest(map, sunDir, sunColor);
  if (forest) scene.add(forest);
  const plumes = buildPlumes([]);
  plumes.visible = false;
  scene.add(plumes);
  return plumes;
};
