import * as THREE from "three";
import { WEAPONS, type WeaponId } from "@halogen/shared";
import { buildWeapon, type WeaponModel } from "./WeaponModels";
import { buildHands } from "./Hands";
import { FpRig } from "./FpRig";

export interface ViewmodelState {
  weapon: WeaponId;
  ads: number;
  sprinting: boolean;
  sliding: boolean;
  speed: number;
  grounded: boolean;
  /** Sideways speed relative to the view, -1 (left) .. 1 (right). */
  strafe: number;
  reload: number;
  draw: number;
  alive: boolean;
  /** Rounds in the held magazine. */
  ammo: number;
}

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

const KICK: Record<WeaponId, { z: number; rot: number }> = {
  vanta: { z: 0.03, rot: 0.045 },
  breaker: { z: 0.09, rot: 0.2 },
  lance: { z: 0.08, rot: 0.16 },
  hornet: { z: 0.026, rot: 0.04 },
  mp40: { z: 0.03, rot: 0.05 },
};

const flashTexture = () => {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, "rgba(255,250,230,1)");
  g.addColorStop(0.25, "rgba(255,190,90,0.9)");
  g.addColorStop(1, "rgba(255,120,40,0)");
  ctx.fillStyle = g;
  ctx.translate(s / 2, s / 2);
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(-6, 0);
    ctx.lineTo(0, -s / 2);
    ctx.lineTo(6, 0);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.22, 0, Math.PI * 2);
  ctx.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};


/** First-person weapon + arms rendered in their own scene/camera. */
export class Viewmodel {
  readonly scene = new THREE.Scene();
  /** A wider view than the world needs keeps the gun and arms from filling the screen. */
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.01, 10);
  private readonly rig = new THREE.Group();
  private readonly models = new Map<WeaponId, WeaponModel>();
  private current: WeaponModel | null = null;
  private currentId: WeaponId | null = null;
  private readonly flash: THREE.Mesh;
  private readonly hemi: THREE.HemisphereLight;
  private readonly key: THREE.DirectionalLight;
  private readonly rim: THREE.DirectionalLight;
  private readonly flashLight: THREE.PointLight;
  private flashTime = 0;
  private bobPhase = 0;
  private sway = new THREE.Vector2();
  /** Low-passed inputs: raw speed, strafe and mouse deltas jitter from frame to frame (and from net corrections). */
  private speedS = 0;
  private mouseV = new THREE.Vector2();
  private sprintT = 0;
  private runT = 0;
  private slideT = 0;
  private moveT = 0;
  private airT = 0;
  private strafeT = 0;
  /** 1 while firing (and shortly after): the run pose gives way to the shouldered gun. */
  private fireT = 0;
  private adsT = 0;
  private kickZ = 0;
  private kickZv = 0;
  private kickR = 0;
  private kickRv = 0;
  private landY = 0;
  private landV = 0;
  private sinceShot = 10;
  private time = 0;
  private readonly tmp = new THREE.Vector3();
  hidden = false;

  constructor(env: THREE.Texture | null, _accent?: number) {
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.9;
    // Less flat fill, a stronger warm key and a cool rim: shape on every part.
    this.hemi = new THREE.HemisphereLight(0xc4d4f5, 0x6a5a48, 0.55);
    this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xfff0dc, 2.9);
    this.key.position.set(-0.5, 1, 0.6);
    this.rim = new THREE.DirectionalLight(0xa8d4ff, 0.9);
    this.rim.position.set(0.8, 0.3, -1);
    this.scene.add(this.key, this.rim);
    this.scene.add(this.camera);
    this.camera.add(this.rig);

    for (const id of Object.keys(WEAPONS) as WeaponId[]) {
      const m = buildWeapon(id);
      m.root.add(buildHands(id));
      m.root.visible = false;
      this.rig.add(m.root);
      this.models.set(id, m);
    }

    this.flash = new THREE.Mesh(
      new THREE.PlaneGeometry(0.22, 0.22),
      new THREE.MeshBasicMaterial({ map: flashTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.flash.visible = false;
    this.flashLight = new THREE.PointLight(0xffb060, 0, 1.6, 2);
    this.scene.add(this.flashLight);
  }

  /**
   * Match the world: `sun` = how much direct sunlight reaches the player
   * (0 in shadow), `sky` = open sky (low under roofs and in tunnels).
   */
  setAmbient(sun: number, sky: number) {
    this.key.intensity = 2.9 * (0.16 + 0.84 * sun);
    this.hemi.intensity = 0.55 * (0.4 + 0.6 * sky);
    this.rim.intensity = 0.9 * (0.45 + 0.55 * sky);
    this.scene.environmentIntensity = 0.9 * (0.35 + 0.65 * sky);
  }

  /** The animated rig replacing the built model for the Vanta, when loaded. */
  private animated: FpRig | null = null;
  private emptyReload = false;

  /** Temporarily show every weapon (used to precompile shaders). */
  showAll(show: boolean) {
    for (const [id, m] of this.models) m.root.visible = show || id === this.currentId;
  }

  setAspect(aspect: number) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setWeapon(id: WeaponId) {
    if (id === this.currentId) return;
    if (this.current) this.current.root.visible = false;
    const m = this.models.get(id)!;
    if (this.animated) this.animated.root.visible = false;
    // Every gun is held by the animated arms (the built model is the fallback if they did not load).
    const rigged = FpRig.m4;
    if (rigged && !rigged.has(id)) rigged.mount(id, buildWeapon(id));
    this.animated = rigged && rigged.has(id) ? rigged : null;
    if (this.animated) {
      this.animated.show(id);
      if (this.animated.root.parent !== this.rig) this.rig.add(this.animated.root);
      this.animated.root.visible = true;
      m.root.visible = false;
      this.animated.muzzle.add(this.flash);
    } else {
      m.root.visible = true;
      m.muzzleNode.add(this.flash);
    }
    this.current = m;
    this.currentId = id;
  }

  onShot() {
    if (!this.currentId) return;
    const k = KICK[this.currentId];
    const ads = this.adsT;
    // Aiming: the kick goes straight back instead of tipping the gun, so the
    // sight stays on the bullet line (the camera recoil already shows the climb).
    this.kickZv += k.z * 38 * (1 - 0.2 * ads);
    this.kickRv += k.rot * 30 * (1 - 0.85 * ads);
    this.flashTime = 0.05;
    this.flash.rotation.z = Math.random() * Math.PI;
    const sc = this.currentId === "breaker" ? 1.6 : 1.1;
    this.flash.scale.setScalar(sc * (0.8 + Math.random() * 0.4));
    this.sinceShot = 0;
  }

  private lastReload = -1;
  /** Shell-fed reload: eased lift into the loading pose (survives interrupts without a pop). */
  private shellPose = 0;
  /** Shells counted in the tube last frame (-1 = not reloading). */
  private lastShells = -1;

  onLand(speed: number) {
    this.landV -= Math.min(1.2, speed / 10) * 0.9;
  }

  update(dt: number, s: ViewmodelState, mouseDX: number, mouseDY: number, viewBob: boolean) {
    this.time += dt;
    this.sinceShot += dt;
    if (s.weapon !== this.currentId) this.setWeapon(s.weapon);
    const m = this.current!;
    const def = WEAPONS[s.weapon];
    // The sim already ramps ADS over its aim time (and ClientGame interpolates it between ticks):
    // no extra easing here, it only delayed the sight reaching the crosshair.
    this.adsT = s.ads;
    const ads = this.adsT * this.adsT * (3 - 2 * this.adsT);
    this.sprintT = damp(this.sprintT, s.sprinting && s.reload < 0 ? 1 : 0, 9, dt);
    // Humans never send Btn.Sprint (running is the default speed), so the run pose follows speed.
    const firing = this.sinceShot < 0.4;
    this.fireT = damp(this.fireT, firing ? 1 : 0, firing ? 30 : 5, dt);
    const running = s.grounded && !s.sliding && s.reload < 0 && s.speed > 3.5 ? clamp01((s.speed - 3.5) / 3.5) : 0;
    this.runT = damp(this.runT, running, 9, dt);
    this.slideT = damp(this.slideT, s.sliding ? 1 : 0, 12, dt);
    this.strafeT = damp(this.strafeT, s.strafe, 5, dt);
    this.speedS = damp(this.speedS, s.speed, 8, dt);
    const run = this.runT * (1 - ads) * (1 - this.fireT);
    const slide = this.slideT * (1 - ads);
    const tilt = this.strafeT * (1 - ads);

    // Movement bob (arcade-shooter style): a clear side-to-side swing with a dip on every step, the gun
    // rolling and yawing with it. Nearly still while aiming.
    if (s.grounded && !s.sliding) this.bobPhase += dt * this.speedS * 1.3;
    this.moveT = damp(this.moveT, s.grounded && !s.sliding ? clamp01(this.speedS / 6.6) : 0, 6, dt);
    const bobAmp = this.moveT * (1 - 0.93 * ads) * (viewBob ? 1 : 0.35);
    const sway1 = Math.sin(this.bobPhase);
    const bx = sway1 * 0.024 * bobAmp;
    // A smooth dip twice per cycle (|cos| had a sharp corner on every step: that was the jerk).
    const by = -(0.5 + 0.5 * Math.cos(2 * this.bobPhase)) * 0.014 * bobAmp;
    // In the air the gun floats up on the way down and sinks on the way up (the landing spring follows).
    this.airT = damp(this.airT, s.grounded ? 0 : 1, s.grounded ? 18 : 7, dt);
    const air = this.airT * (1 - ads);

    // Mouse sway (lags behind the view).
    const swayScale = 1 - 0.92 * ads;
    // Mouse as a speed (px/s, so it does not depend on the frame rate), smoothed twice before it moves the gun.
    const md = Math.max(dt, 1 / 240);
    this.mouseV.x = damp(this.mouseV.x, mouseDX / md, 14, dt);
    this.mouseV.y = damp(this.mouseV.y, mouseDY / md, 14, dt);
    this.sway.x = damp(this.sway.x, THREE.MathUtils.clamp((-this.mouseV.x * 0.0004) / 60, -0.04, 0.04) * swayScale, 6, dt);
    this.sway.y = damp(this.sway.y, THREE.MathUtils.clamp((this.mouseV.y * 0.00035) / 60, -0.03, 0.03) * swayScale, 6, dt);
    const breathe = Math.sin(this.time * 1.7) * 0.0022 * (1 - ads);

    // Springs: recoil + landing. Integrated in fixed 1/240 s substeps: one big
    // step at a low frame rate (c·dt > 1) made the springs diverge and fling the
    // gun off screen on the first shot.
    const spring = (x: number, v: number, k: number, c: number): [number, number] => {
      const n = Math.min(60, Math.max(1, Math.ceil(dt * 240)));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        v += (-k * x - c * v) * h;
        x += v * h;
      }
      return [x, v];
    };
    // Critically damped (c = 2√k): the gun settles after each round without wobbling.
    [this.kickZ, this.kickZv] = spring(this.kickZ, this.kickZv, 220, 29.7);
    [this.kickR, this.kickRv] = spring(this.kickR, this.kickRv, 200, 28.3);
    [this.landY, this.landV] = spring(this.landY, this.landV, 160, 14);

    const r = s.reload >= 0 ? clamp01(s.reload) : -1;
    const shellFed = def.shellReload !== undefined;
    let reloadT: number;
    let thumb = 0;
    if (shellFed) {
      // Tube-fed: the gun rolls over to the loading port and stays there while
      // shells go in one at a time (r × magSize = shells loaded + phase of the
      // current one); it eases back up on the last shell or when the trigger
      // cuts the reload short.
      this.shellPose = damp(this.shellPose, r >= 0 ? 1 : 0, r >= 0 ? 10 : 13, dt);
      if (r >= 0) {
        const x = r * def.magSize;
        const loaded = Math.floor(x + 1e-4);
        const ph = x - loaded;
        // Shell seated: a small shove through the springs.
        if (this.lastShells >= 0 && loaded > this.lastShells) {
          this.kickRv += 1.2;
          this.kickZv -= 0.35;
        }
        this.lastShells = loaded;
        // Thumb pushes the shell in during the second half of each step.
        thumb = Math.sin(Math.PI * clamp01((ph - 0.35) / 0.6));
      } else this.lastShells = -1;
      reloadT = this.shellPose * 0.82;
    } else {
      // Reload beats: the mag seating and the charge at the end jolt the springs.
      if (r >= 0 && this.lastReload >= 0) {
        if (this.lastReload < 0.8 && r >= 0.8) this.kickRv += 2.6;
        if (this.lastReload < 0.93 && r >= 0.93) {
          this.kickZv += 0.5;
          this.kickRv -= 1.6;
        }
      }
      reloadT = r >= 0 ? Math.sin(Math.PI * clamp01(r * 1.15 - 0.05)) : 0;
      this.shellPose = 0;
      this.lastShells = -1;
    }
    this.lastReload = r;
    // The animated rig brings its own draw and reload motion: none of the procedural dips for it.
    const fp = this.animated;
    if (fp) {
      if (s.reload < 0) this.emptyReload = s.ammo <= 0;
      fp.update({ draw: s.draw, reload: s.reload, empty: this.emptyReload, sinceShot: this.sinceShot, ads: s.ads, cycle: clamp01(this.sinceShot / Math.max(0.05, def.fireInterval)) });
      reloadT = 0;
      thumb = 0;
    }
    const drawOff = fp ? 0 : 1 - easeOut(clamp01(s.draw));
    const sprint = this.sprintT * (1 - ads);

    // The animated rig is authored around the camera: at the hip it is pushed out and down a little so it
    // takes less of the screen; aiming slides its sight to the centre.
    const hipX = fp ? 0.035 : 0.16,
      hipY = fp ? -0.05 : -0.175,
      hipZ = fp ? -0.17 : -0.42;
    const px = hipX + ((fp ? fp.adsOffset.x : 0) - hipX) * ads;
    const py = hipY + ((fp ? fp.adsOffset.y : -m.sightY) - hipY) * ads;
    const pz = hipZ + ((fp ? fp.adsOffset.z : m.adsZ) - hipZ) * ads;
    this.rig.position.set(
      px + bx + this.sway.x - sprint * 0.06 - reloadT * 0.02 - run * 0.025 - slide * 0.07 - tilt * 0.022,
      py + by + this.sway.y + breathe - sprint * 0.05 - reloadT * 0.07 - drawOff * 0.3 + this.landY * 0.08 + thumb * 0.012 - run * 0.025 - slide * 0.055 + air * 0.028,
      pz + this.kickZ + sprint * 0.03 - thumb * 0.01 + run * 0.015 + slide * 0.02,
    );
    this.rig.rotation.set(
      this.kickR - sprint * 0.18 - reloadT * 0.4 - drawOff * 1.0 + this.sway.y * 1.2 + this.landY * 0.16 + thumb * 0.05 - run * 0.07 + slide * 0.08 + air * 0.07 + by * 1.0,
      -this.sway.x * 1.4 + sprint * 0.6 + reloadT * 0.1 + run * 0.14 + slide * 0.16 + sway1 * 0.035 * bobAmp,
      this.sway.x * 1.8 + sprint * 0.3 + reloadT * 0.55 + sway1 * 0.06 * bobAmp + run * 0.12 + slide * 0.55 - tilt * 0.11,
    );

    // Animated parts.
    if (m.mag) {
      let off = 0;
      if (r >= 0) {
        if (r < 0.12) off = 0;
        else if (r < 0.42) off = -(((r - 0.12) / 0.3) ** 2) * 0.28;
        else if (r < 0.55) off = -0.28;
        else if (r < 0.82) off = -0.28 * (1 - easeOut((r - 0.55) / 0.27));
      }
      m.mag.position.y = (m.mag.userData.baseY ??= m.mag.position.y) + off;
    }
    const cycle = clamp01(this.sinceShot / Math.max(0.05, def.fireInterval));
    if (m.pump) {
      const t = clamp01((cycle - 0.25) / 0.45);
      m.pump.position.z = (m.pump.userData.baseZ ??= m.pump.position.z) + Math.sin(Math.PI * t) * 0.09;
    }
    if (m.bolt) {
      const t = clamp01((cycle - 0.2) / 0.55);
      const sweep = Math.sin(Math.PI * t);
      m.bolt.rotation.z = sweep * 1.1;
      m.bolt.position.z = (m.bolt.userData.baseZ ??= m.bolt.position.z) + Math.max(0, sweep - 0.4) * 0.12;
    }
    if (m.slide) {
      const t = clamp01(this.sinceShot / 0.09);
      m.slide.position.z = (m.slide.userData.baseZ ??= m.slide.position.z) + Math.sin(Math.PI * t) * 0.035;
    }

    // Muzzle flash.
    this.flashTime -= dt;
    const flashing = this.flashTime > 0;
    this.flash.visible = flashing;
    (fp ? fp.muzzle : m.muzzleNode).getWorldPosition(this.tmp);
    this.flashLight.position.copy(this.tmp);
    this.flashLight.intensity = flashing ? 2.5 * Math.min(1, this.flashTime / 0.05) : 0;

    const scopedOut = def.scoped && s.ads > 0.92;
    this.rig.visible = s.alive && !scopedOut && !this.hidden;
  }

  /** Muzzle position expressed in view (camera) space. */
  muzzleViewSpace(out: THREE.Vector3): THREE.Vector3 {
    if (this.animated) return this.animated.muzzle.getWorldPosition(out);
    if (!this.current) return out.set(0.15, -0.1, -0.6);
    this.camera.updateMatrixWorld();
    this.current.muzzleNode.getWorldPosition(out);
    return this.camera.worldToLocal(out);
  }

  /** Ejection port position in view space (shell casings). */
  ejectViewSpace(out: THREE.Vector3): THREE.Vector3 {
    if (this.animated) return this.animated.eject.getWorldPosition(out);
    if (!this.current) return out.set(0.18, -0.12, -0.4);
    this.camera.updateMatrixWorld();
    out.copy(this.current.ejectPort);
    this.current.root.localToWorld(out);
    return this.camera.worldToLocal(out);
  }

  get weaponId() {
    return this.currentId;
  }
}
