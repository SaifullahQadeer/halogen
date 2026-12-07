import * as THREE from "three";
import type { WeaponId } from "@halogen/shared";
import { Billboards, viewportUniform } from "./Billboards";

export type SurfaceKind = "concrete" | "metal" | "polymer" | "flesh";

const radialTexture = (inner: string, outer: string, size = 64) => {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, inner);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

/** Bullet hole: dark core, cracked rim, scorch falloff (white = tintable by instance colour). */
const decalTexture = () => {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(0.16, "rgba(10,10,10,1)");
  g.addColorStop(0.22, "rgba(120,120,120,0.9)");
  g.addColorStop(0.42, "rgba(60,60,60,0.45)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  ctx.strokeStyle = "rgba(20,20,20,0.6)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + Math.random() * 0.5;
    ctx.beginPath();
    ctx.moveTo(s / 2 + Math.cos(a) * s * 0.12, s / 2 + Math.sin(a) * s * 0.12);
    ctx.lineTo(s / 2 + Math.cos(a + 0.2) * s * (0.25 + Math.random() * 0.15), s / 2 + Math.sin(a + 0.2) * s * (0.25 + Math.random() * 0.15));
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  // Sound-pack bullet hole (public/textures/pack): replaces the drawn one once loaded, same material.
  const img = new Image();
  img.onload = () => {
    // The image is a black hole inside a light-grey ragged rim. As in DEADSHOT: a solid black hole and the
    // rim only as a faint shade on the wall (drawn at full strength the rim read as a bright star).
    ctx.clearRect(0, 0, s, s);
    ctx.drawImage(img, 0, 0, s, s);
    const px = ctx.getImageData(0, 0, s, s);
    const d = px.data;
    for (let i = 0; i < d.length; i += 4) {
      const core = (d[i] + d[i + 1] + d[i + 2]) / 3 < 90;
      d[i + 3] = Math.round(d[i + 3] * (core ? 1 : 0.2));
      d[i] = d[i + 1] = d[i + 2] = core ? 8 : 45;
    }
    ctx.putImageData(px, 0, 0);
    t.needsUpdate = true;
  };
  img.src = `${import.meta.env.BASE_URL}textures/pack/newhole.webp`;
  return t;
};

/** Pack bullet-trail texture (public/textures/pack/looptrail.webp), repeating across the trail. */
const trailTexture = () => {
  const t = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}textures/pack/looptrail.webp`);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
};

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  max: number;
  r: number;
  g: number;
  b: number;
  s0: number;
  s1: number;
  a0: number;
  gravity: number;
  drag: number;
}

const newParticle = (): Particle => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, r: 1, g: 1, b: 1, s0: 1, s1: 1, a0: 1, gravity: 0, drag: 0 });

interface Shell {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  spin: THREE.Vector3;
  ground: number;
  life: number;
  bounced: number;
  scale: number;
}

const MAX_SPARKS = 500;
const MAX_PUFFS = 160;
const MAX_DECALS = 300;
const MAX_TRACERS = 48;
const MAX_SHELLS = 48;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const Z = new THREE.Vector3(0, 0, 1);

/**
 * All transient combat effects, pooled and instanced so each effect type is
 * a single draw call regardless of how much is happening: tracers, impact
 * decals, sparks, dust/smoke puffs and debris, ejected shell casings, muzzle
 * flashes, plus ambient dust motes and furnace embers.
 */
export class Effects {
  readonly group = new THREE.Group();
  // Tracers: camera-facing streaks (one instanced draw).
  private readonly tracers: THREE.Mesh;
  private readonly tracerGeo: THREE.InstancedBufferGeometry;
  private readonly tracerTail: THREE.InstancedBufferAttribute;
  private readonly tracerHead: THREE.InstancedBufferAttribute;
  private readonly tracerCol: THREE.InstancedBufferAttribute;
  private readonly tracerState: { from: THREE.Vector3; dir: THREE.Vector3; len: number; travelled: number; alive: boolean; color: THREE.Color }[] = [];
  private tracerIdx = 0;
  // Decals.
  private readonly decals: THREE.InstancedMesh;
  private decalIdx = 0;
  private decalCount = 0;
  // Particles.
  private readonly sparks: Billboards;
  private readonly puffs: Billboards;
  private readonly sparkPool: Particle[] = Array.from({ length: MAX_SPARKS }, newParticle);
  private readonly puffPool: Particle[] = Array.from({ length: MAX_PUFFS }, newParticle);
  private sparkHead = 0;
  private puffHead = 0;
  // Shells.
  private readonly shells: THREE.InstancedMesh;
  private readonly shellState: Shell[] = [];
  private shellIdx = 0;
  // Muzzle flashes (3rd person) + shared flash light.
  private readonly flashes: { sprite: THREE.Sprite; life: number }[] = [];
  private flashIdx = 0;
  private readonly flashLight: THREE.PointLight;
  private flashLightLife = 0;
  // Atmosphere.
  readonly dust: Billboards;
  readonly embers: Billboards;
  private readonly dustVel: Float32Array;
  private readonly emberLife: Float32Array;
  dustCount = 0;
  private embersOn = true;
  /** Realistic (mist) vs reduced (dust) hit effects on operators. */
  realisticHits = true;

  constructor() {
    // Tracers: a ribbon between tail and head, always facing the camera, at
    // most ~2 px wide and faded out near the lens (a world-width box became a
    // thick bar across the screen whenever a round passed close to the view).
    const tg = new THREE.InstancedBufferGeometry();
    tg.setAttribute("position", new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
    tg.setIndex([0, 1, 2, 0, 2, 3]);
    const inst = (n: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TRACERS * n), n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.tracerTail = inst(3);
    this.tracerHead = inst(3);
    this.tracerCol = inst(4);
    tg.setAttribute("iTail", this.tracerTail);
    tg.setAttribute("iHead", this.tracerHead);
    tg.setAttribute("iCol", this.tracerCol);
    tg.instanceCount = 0;
    this.tracerGeo = tg;
    const tm = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      // Pack trail texture: rippled vapour lines that fade from the head back (alpha = intensity), scrolled as it flies.
      uniforms: { uWidth: { value: 0.024 }, uMaxPx: { value: 3.2 }, uViewH: viewportUniform, uTrail: { value: trailTexture() }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 iTail;
        attribute vec3 iHead;
        attribute vec4 iCol;
        uniform float uWidth, uMaxPx, uViewH;
        varying vec2 vUv;
        varying vec4 vCol;
        void main() {
          vec4 a = viewMatrix * vec4(iTail, 1.0);
          vec4 b = viewMatrix * vec4(iHead, 1.0);
          vec4 p = mix(a, b, position.x);
          vec3 dir = b.xyz - a.xyz;
          float dl = length(dir);
          dir = dl > 1e-5 ? dir / dl : vec3(0.0, 0.0, -1.0);
          vec3 side = cross(dir, normalize(p.xyz));
          float sl = length(side);
          side = sl > 1e-4 ? side / sl : vec3(1.0, 0.0, 0.0);
          float dist = max(0.05, -p.z);
          float pxPerM = projectionMatrix[1][1] * uViewH * 0.5 / dist;
          float w = min(uWidth, uMaxPx / pxPerM);
          // Below ~0.8 px, keep the width and fade instead (no shimmering sub-pixel lines).
          float minW = 0.8 / pxPerM;
          float thin = clamp(w / minW, 0.0, 1.0);
          p.xyz += side * position.y * max(w, minW);
          vUv = position.xy;
          vCol = iCol;
          vCol.a *= thin * smoothstep(2.5, 7.0, dist);
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTrail;
        uniform float uTime;
        varying vec2 vUv;
        varying vec4 vCol;
        void main() {
          float across = 1.0 - vUv.y * vUv.y;
          float along = vUv.x * vUv.x; // bright head, fading tail
          // Texture: u across the trail, v from the head (0) back along it, the ripples drifting with time.
          float ripple = texture2D(uTrail, vec2(vUv.y * 0.5 + 0.5 + uTime * 0.6, (1.0 - vUv.x) * 0.62)).a;
          float core = across * along;
          gl_FragColor = vec4(vCol.rgb, (core * 0.55 + ripple * across * 0.9) * along * vCol.a);
        }`,
    });
    this.tracers = new THREE.Mesh(tg, tm);
    this.tracers.frustumCulled = false;
    this.tracers.renderOrder = 3;
    for (let i = 0; i < MAX_TRACERS; i++) {
      this.tracerState.push({ from: new THREE.Vector3(), dir: new THREE.Vector3(), len: 0, travelled: 0, alive: false, color: new THREE.Color() });
    }
    this.group.add(this.tracers);

    // Decals: instanced quads, tinted per surface via instance colour.
    const dMat = new THREE.MeshBasicMaterial({ map: decalTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.decals = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.13, 0.13), dMat, MAX_DECALS);
    this.decals.frustumCulled = false;
    this.decals.count = 0;
    this.decals.renderOrder = 1;
    for (let i = 0; i < MAX_DECALS; i++) this.decals.setColorAt(i, _c.setRGB(1, 1, 1));
    this.group.add(this.decals);

    this.sparks = new Billboards({ max: MAX_SPARKS, size: 0.03, maxPx: 10, perInstanceColor: true });
    this.puffs = new Billboards({ max: MAX_PUFFS, size: 0.5, maxPx: 260, perInstanceColor: true, perInstanceSizeAlpha: true, additive: false, nearFade: 0.6 });
    this.group.add(this.sparks.mesh, this.puffs.mesh);

    // Shell casings (brass), tumbling with a simple bounce.
    const sg = new THREE.CylinderGeometry(0.0045, 0.0045, 0.045, 8);
    sg.rotateZ(Math.PI / 2);
    this.shells = new THREE.InstancedMesh(sg, new THREE.MeshStandardMaterial({ color: 0xb08a3a, roughness: 0.3, metalness: 1 }), MAX_SHELLS);
    this.shells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shells.frustumCulled = false;
    this.shells.count = 0;
    this.shells.castShadow = false;
    for (let i = 0; i < MAX_SHELLS; i++) this.shellState.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(), ground: 0, life: 0, bounced: 0, scale: 1 });
    this.group.add(this.shells);

    // Third-person muzzle flashes.
    const fTex = radialTexture("rgba(255,236,190,1)", "rgba(255,130,40,0)");
    for (let i = 0; i < 12; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: fTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      s.visible = false;
      this.group.add(s);
      this.flashes.push({ sprite: s, life: 0 });
    }
    // One shared flash light (kept in the scene; intensity toggled to avoid shader recompiles).
    this.flashLight = new THREE.PointLight(0xffa860, 0, 9, 2);
    this.group.add(this.flashLight);

    // Dust motes around the camera; embers above the furnace core.
    const DUST = 260;
    // Faint: in daylight bright motes read as specks on the screen, not as air.
    this.dust = new Billboards({ max: DUST, size: 0.01, maxPx: 2, color: 0xfff0dc, opacity: 0.2, nearFade: 1.2, farFade: 16 });
    this.dustVel = new Float32Array(DUST * 3);
    for (let i = 0; i < DUST; i++) {
      this.dust.offsets[i * 3] = (Math.random() - 0.5) * 28;
      this.dust.offsets[i * 3 + 1] = Math.random() * 9;
      this.dust.offsets[i * 3 + 2] = (Math.random() - 0.5) * 28;
      this.dustVel[i * 3] = (Math.random() - 0.5) * 0.12 + 0.08;
      this.dustVel[i * 3 + 1] = (Math.random() - 0.5) * 0.05;
      this.dustVel[i * 3 + 2] = (Math.random() - 0.5) * 0.12;
    }
    const EMB = 70;
    this.embers = new Billboards({ max: EMB, size: 0.035, maxPx: 5, color: 0xff9a4a, opacity: 0.95 });
    this.emberLife = new Float32Array(EMB).map(() => Math.random() * 4);
    this.embers.count = EMB;
    this.group.add(this.dust.mesh, this.embers.mesh);
  }

  /** The shared flash light is dropped entirely on the lowest preset. */
  setFlashLight(enabled: boolean) {
    this.flashLight.visible = enabled;
  }

  /** Density of ambient particles for the quality preset (0..1). */
  setAtmosphere(level: number) {
    this.dustCount = Math.round((this.dust.offsets.length / 3) * level);
    this.dust.count = this.dustCount;
    this.embersOn = level > 0;
    this.embers.mesh.visible = this.embersOn;
  }

  // ── Spawning ─────────────────────────────────────────────────────────
  /** A tracer round from `from` to `to` (starts a little ahead of the muzzle). */
  tracer(from: THREE.Vector3, to: THREE.Vector3, color = 0xffd7a0) {
    const dist = from.distanceTo(to);
    if (dist < 4) return;
    const t = this.tracerState[this.tracerIdx];
    this.tracerIdx = (this.tracerIdx + 1) % MAX_TRACERS;
    t.dir.copy(to).sub(from).normalize();
    t.from.copy(from).addScaledVector(t.dir, 1.2);
    t.len = dist - 1.2;
    t.travelled = 0;
    t.alive = true;
    t.color.setHex(color);
  }

  private spark(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, r: number, g: number, b: number, gravity = 9) {
    const p = this.sparkPool[this.sparkHead];
    this.sparkHead = (this.sparkHead + 1) % MAX_SPARKS;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.life = p.max = life;
    p.r = r;
    p.g = g;
    p.b = b;
    p.gravity = gravity;
    p.drag = 1.5;
  }

  private puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, col: number, s0: number, s1: number, a0: number, gravity = 0, drag = 2.5) {
    const p = this.puffPool[this.puffHead];
    this.puffHead = (this.puffHead + 1) % MAX_PUFFS;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.life = p.max = life;
    _c.setHex(col);
    p.r = _c.r;
    p.g = _c.g;
    p.b = _c.b;
    p.s0 = s0;
    p.s1 = s1;
    p.a0 = a0;
    p.gravity = gravity;
    p.drag = drag;
  }

  private decal(point: THREE.Vector3, normal: THREE.Vector3, tint: number, scale: number) {
    _q.setFromUnitVectors(Z, normal);
    _q.multiply(new THREE.Quaternion().setFromAxisAngle(Z, Math.random() * Math.PI * 2));
    _v.copy(point).addScaledVector(normal, 0.004);
    _s.setScalar(scale * (0.75 + Math.random() * 0.5));
    _m.compose(_v, _q, _s);
    this.decals.setMatrixAt(this.decalIdx, _m);
    this.decals.setColorAt(this.decalIdx, _c.setHex(tint));
    this.decalIdx = (this.decalIdx + 1) % MAX_DECALS;
    this.decalCount = Math.min(MAX_DECALS, this.decalCount + 1);
    this.decals.count = this.decalCount;
    this.decals.instanceMatrix.needsUpdate = true;
    if (this.decals.instanceColor) this.decals.instanceColor.needsUpdate = true;
  }

  /** Bullet impact, styled by what was hit. `heavy` scales particle counts (pellets share one). */
  impact(point: THREE.Vector3, normal: THREE.Vector3, kind: SurfaceKind, heavy = 1) {
    const nx = normal.x,
      ny = normal.y,
      nz = normal.z;
    const R = () => Math.random() - 0.5;
    const n = Math.max(1, Math.round(heavy));
    if (kind === "flesh") {
      if (this.realisticHits) {
        for (let i = 0; i < 2 + n; i++) this.puff(point.x, point.y, point.z, nx * 1.2 + R() * 1.2, ny * 0.6 + R() * 0.8, nz * 1.2 + R() * 1.2, 0.35 + Math.random() * 0.2, 0x5a0d0b, 0.08, 0.32, 0.7, 2, 4);
      } else {
        for (let i = 0; i < 2 + n; i++) this.puff(point.x, point.y, point.z, nx + R(), ny * 0.5 + R(), nz + R(), 0.35, 0x8a8478, 0.08, 0.3, 0.5, 0, 4);
      }
      return;
    }
    if (kind === "metal") {
      this.decal(point, normal, 0xb9b4a8, 1.6);
      for (let i = 0; i < 6 * n; i++) {
        const sp = 3 + Math.random() * 5;
        this.spark(point.x, point.y, point.z, (nx + R() * 1.6) * sp, (ny + R() * 1.6 + 0.4) * sp, (nz + R() * 1.6) * sp, 0.15 + Math.random() * 0.25, 1, 0.75, 0.4);
      }
      this.puff(point.x, point.y, point.z, nx * 0.5, ny * 0.5 + 0.3, nz * 0.5, 0.5, 0x6b6b6b, 0.06, 0.28, 0.35, 0, 3);
      return;
    }
    // Concrete / polymer: chips + dust puff + dark hole.
    this.decal(point, normal, kind === "polymer" ? 0x6a6a6a : 0xffffff, 3.2);
    const dustCol = kind === "polymer" ? 0x55534e : 0x9a8f80;
    this.puff(point.x, point.y, point.z, nx * 1.4, ny * 1.4 + 0.25, nz * 1.4, 0.7 + Math.random() * 0.3, dustCol, 0.06, 0.55, 0.65, -0.2, 3.2);
    this.puff(point.x, point.y, point.z, nx * 0.6 + R() * 0.4, ny * 0.6 + 0.4, nz * 0.6 + R() * 0.4, 1.1, dustCol, 0.1, 0.8, 0.35, -0.3, 2.2);
    for (let i = 0; i < 4 * n; i++) {
      const sp = 2 + Math.random() * 3;
      this.puff(point.x, point.y, point.z, (nx + R() * 1.4) * sp, (ny + R() * 1.4 + 0.5) * sp, (nz + R() * 1.4) * sp, 0.5 + Math.random() * 0.4, 0x3d3a35, 0.022, 0.018, 1, 11, 0.6);
    }
    for (let i = 0; i < 2; i++) this.spark(point.x, point.y, point.z, (nx + R()) * 3, (ny + R() + 0.3) * 3, (nz + R()) * 3, 0.08, 1, 0.8, 0.5);
  }

  /** Short additive burst (death, ricochet flare). */
  burst(center: THREE.Vector3, color: number, count = 30) {
    _c.setHex(color);
    for (let i = 0; i < count; i++) {
      const v = _v.set(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize().multiplyScalar(1.5 + Math.random() * 3);
      this.spark(center.x, center.y, center.z, v.x, v.y, v.z, 0.3 + Math.random() * 0.4, _c.r, _c.g, _c.b, 6);
    }
  }

  /** Dust kicked up where a body hits the ground. */
  bodyFall(at: THREE.Vector3) {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      this.puff(at.x, at.y + 0.1, at.z, Math.cos(a) * 1.2, 0.3, Math.sin(a) * 1.2, 1.0, 0x8f8576, 0.2, 0.9, 0.4, -0.1, 2.5);
    }
  }

  muzzleFlash(pos: THREE.Vector3, scale = 1, light = true) {
    const f = this.flashes[this.flashIdx];
    this.flashIdx = (this.flashIdx + 1) % this.flashes.length;
    f.sprite.position.copy(pos);
    f.sprite.scale.setScalar(0.55 * scale * (0.8 + Math.random() * 0.4));
    f.sprite.material.rotation = Math.random() * Math.PI;
    f.sprite.visible = scale > 0.05;
    f.life = 0.05;
    if (light) {
      this.flashLight.position.copy(pos);
      this.flashLightLife = 0.06;
    }
  }

  /** Lingering smoke from a muzzle (`dir` = barrel direction). */
  muzzleSmoke(pos: THREE.Vector3, dir: THREE.Vector3, amount = 1) {
    for (let i = 0; i < Math.round(1 + amount); i++) {
      this.puff(pos.x, pos.y, pos.z, dir.x * 1.5 + (Math.random() - 0.5) * 0.3, dir.y * 1.5 + 0.25, dir.z * 1.5 + (Math.random() - 0.5) * 0.3, 0.8 + Math.random() * 0.5, 0x8c8a86, 0.04, 0.35, 0.22 * amount, -0.25, 3);
    }
  }

  /** Eject a spent casing from `pos` with velocity `vel`; it bounces on `ground`. */
  shell(pos: THREE.Vector3, vel: THREE.Vector3, ground: number, weapon: WeaponId) {
    const s = this.shellState[this.shellIdx];
    this.shellIdx = (this.shellIdx + 1) % MAX_SHELLS;
    s.pos.copy(pos);
    s.vel.copy(vel);
    s.rot.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    s.spin.set((Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30);
    s.ground = ground;
    s.life = 3.5;
    s.bounced = 0;
    s.scale = weapon === "breaker" ? 2.1 : weapon === "lance" ? 1.5 : weapon === "hornet" || weapon === "mp40" ? 0.75 : 1;
    this.shells.count = Math.min(MAX_SHELLS, this.shells.count + 1);
  }

  // ── Update ───────────────────────────────────────────────────────────
  update(dt: number) {
    // Tracers: a short glowing streak travelling at (game) bullet speed.
    (this.tracers.material as THREE.ShaderMaterial).uniforms.uTime.value += dt;
    let tc = 0;
    const ta = this.tracerTail.array as Float32Array,
      ha = this.tracerHead.array as Float32Array,
      ca = this.tracerCol.array as Float32Array;
    for (let i = 0; i < MAX_TRACERS; i++) {
      const t = this.tracerState[i];
      if (!t.alive) continue;
      t.travelled += 360 * dt;
      const streak = Math.min(2.4, t.len * 0.25);
      const head = Math.min(t.len, t.travelled);
      const tail = Math.max(0, head - streak);
      if (tail >= t.len - 0.01) {
        t.alive = false;
        continue;
      }
      const k = tc * 3;
      ta[k] = t.from.x + t.dir.x * tail;
      ta[k + 1] = t.from.y + t.dir.y * tail;
      ta[k + 2] = t.from.z + t.dir.z * tail;
      ha[k] = t.from.x + t.dir.x * head;
      ha[k + 1] = t.from.y + t.dir.y * head;
      ha[k + 2] = t.from.z + t.dir.z * head;
      const c = tc * 4;
      ca[c] = t.color.r * 2.2;
      ca[c + 1] = t.color.g * 2.2;
      ca[c + 2] = t.color.b * 2.2;
      ca[c + 3] = 0.9;
      tc++;
    }
    this.tracerGeo.instanceCount = tc;
    if (tc) {
      this.tracerTail.addUpdateRange(0, tc * 3);
      this.tracerHead.addUpdateRange(0, tc * 3);
      this.tracerCol.addUpdateRange(0, tc * 4);
      this.tracerTail.needsUpdate = this.tracerHead.needsUpdate = this.tracerCol.needsUpdate = true;
    }

    // Sparks (additive; fade by darkening).
    let sc = 0;
    const so = this.sparks.offsets,
      scol = this.sparks.colors!;
    for (const p of this.sparkPool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.vy -= p.gravity * dt;
      const k = 1 - p.drag * dt;
      p.vx *= k;
      p.vy *= k;
      p.vz *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const f = Math.max(0, p.life / p.max);
      so[sc * 3] = p.x;
      so[sc * 3 + 1] = p.y;
      so[sc * 3 + 2] = p.z;
      scol[sc * 3] = p.r * f * 2.2;
      scol[sc * 3 + 1] = p.g * f * 2.2;
      scol[sc * 3 + 2] = p.b * f * 2.2;
      sc++;
    }
    this.sparks.count = sc;
    if (sc) this.sparks.commit(sc);


    // Puffs, smoke, debris (normal blending, grow + fade).
    let pc = 0;
    const po = this.puffs.offsets,
      pcol = this.puffs.colors!,
      psa = this.puffs.sizeAlpha!;
    for (const p of this.puffPool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.vy -= p.gravity * dt;
      const k = Math.max(0, 1 - p.drag * dt);
      p.vx *= k;
      p.vy *= k;
      p.vz *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = 1 - Math.max(0, p.life / p.max);
      po[pc * 3] = p.x;
      po[pc * 3 + 1] = p.y;
      po[pc * 3 + 2] = p.z;
      pcol[pc * 3] = p.r;
      pcol[pc * 3 + 1] = p.g;
      pcol[pc * 3 + 2] = p.b;
      psa[pc * 2] = (p.s0 + (p.s1 - p.s0) * Math.sqrt(t)) / 0.5;
      psa[pc * 2 + 1] = p.a0 * (1 - t) * (1 - t);
      pc++;
    }
    this.puffs.count = pc;
    if (pc) this.puffs.commit(pc);

    // Shell casings.
    let shc = 0;
    for (const s of this.shellState) {
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.bounced < 3) {
        s.vel.y -= 9.8 * dt;
        s.pos.addScaledVector(s.vel, dt);
        s.rot.x += s.spin.x * dt;
        s.rot.y += s.spin.y * dt;
        s.rot.z += s.spin.z * dt;
        if (s.pos.y < s.ground + 0.005) {
          s.pos.y = s.ground + 0.005;
          s.vel.y = -s.vel.y * 0.35;
          s.vel.x *= 0.5;
          s.vel.z *= 0.5;
          s.spin.multiplyScalar(0.4);
          s.bounced++;
          if (s.bounced >= 3) s.rot.set(0, s.rot.y, 0);
        }
      }
      const fade = Math.min(1, s.life / 0.4);
      _q.setFromEuler(s.rot);
      _m.compose(s.pos, _q, _s.setScalar(s.scale * fade));
      this.shells.setMatrixAt(shc++, _m);
    }
    this.shells.count = shc;
    if (shc) this.shells.instanceMatrix.needsUpdate = true;

    for (const f of this.flashes) {
      if (f.life <= 0) continue;
      f.life -= dt;
      if (f.life <= 0) f.sprite.visible = false;
    }
    // Decay rather than switch: a hard on/off light strobes the whole scene on full-auto.
    this.flashLightLife = Math.max(0, this.flashLightLife - dt);
    const fl = this.flashLightLife / 0.06;
    this.flashLight.intensity = 12 * fl * fl;
  }

  updateAtmosphere(dt: number, camera: THREE.Camera) {
    const cp = camera.position;
    const a = this.dust.offsets;
    const v = this.dustVel;
    const H = 14;
    for (let i = 0; i < this.dustCount; i++) {
      const k = i * 3;
      a[k] += v[k] * dt;
      a[k + 1] += v[k + 1] * dt;
      a[k + 2] += v[k + 2] * dt;
      if (a[k] - cp.x > H) a[k] -= 2 * H;
      else if (a[k] - cp.x < -H) a[k] += 2 * H;
      if (a[k + 2] - cp.z > H) a[k + 2] -= 2 * H;
      else if (a[k + 2] - cp.z < -H) a[k + 2] += 2 * H;
      if (a[k + 1] > 9) a[k + 1] = 0.2;
      else if (a[k + 1] < 0.1) a[k + 1] = 8.8;
    }
    if (this.dustCount) this.dust.commit(this.dustCount);
    if (this.embersOn) {
      const e = this.embers.offsets;
      for (let i = 0; i < this.emberLife.length; i++) {
        this.emberLife[i] -= dt;
        const k = i * 3;
        if (this.emberLife[i] <= 0) {
          this.emberLife[i] = 2 + Math.random() * 3;
          e[k] = (Math.random() - 0.5) * 1.2;
          e[k + 1] = 6.4 + Math.random() * 0.4;
          e[k + 2] = (Math.random() - 0.5) * 1.2;
        } else {
          e[k] += Math.sin(this.emberLife[i] * 3 + i) * 0.25 * dt;
          e[k + 1] += (0.9 + (i % 5) * 0.12) * dt;
          e[k + 2] += Math.cos(this.emberLife[i] * 2.3 + i) * 0.25 * dt;
        }
      }
      this.embers.commit();
    }
  }

  /** Warm-up helper: make every pooled effect renderable for one frame. */
  setAllVisible(v: boolean) {
    this.tracerGeo.instanceCount = v ? 1 : 0;
    this.decals.count = v ? Math.max(1, this.decalCount) : this.decalCount;
    this.shells.count = v ? 1 : 0;
    this.sparks.count = v ? 1 : 0;
    this.puffs.count = v ? 1 : 0;
    for (const f of this.flashes) f.sprite.visible = v;
  }

  clear() {
    for (const t of this.tracerState) t.alive = false;
    for (const p of this.sparkPool) p.life = 0;
    for (const p of this.puffPool) p.life = 0;
    for (const s of this.shellState) s.life = 0;
    for (const f of this.flashes) f.sprite.visible = false;
    this.decalCount = 0;
    this.decals.count = 0;
    this.tracerGeo.instanceCount = 0;
    this.shells.count = 0;
    this.sparks.count = 0;
    this.puffs.count = 0;
  }
}
