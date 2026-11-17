import * as THREE from "three";
import {
  Btn,
  PLAYER,
  TICK_DT,
  WEAPONS,
  hitTestPose,
  lerp,
  lerpAngle,
  type GameEvent,
  type InputCommand,
  type MaterialId,
  type PlayerSnapshot,
  type WeaponId,
  type WeaponSlot,
  type WorldSnapshot,
} from "@halogen/shared";
import type { AudioEngine } from "../audio/AudioEngine";
import type { Input } from "../core/Input";
import { verticalFov, type Action, type Settings } from "../core/Settings";
import { createCombatant, type Combatant } from "../render/Combatant";
import type { SurfaceKind } from "../render/Effects";
import type { GameRenderer } from "../render/GameRenderer";
import type { Session } from "../session/Session";
import { DamageNumbers } from "../ui/DamageNumbers";
import { h } from "../ui/dom";
import { Hud } from "../ui/Hud";
import { clickToPlay, DeathScreen, pauseMenu, resultsScreen } from "../ui/Overlays";
import { Scoreboard } from "../ui/Scoreboard";

export interface ClientGameCallbacks {
  onExit: () => void;
  onPlayAgain: () => void;
}

const STREAKS: Record<number, string> = { 3: "On a roll", 5: "Rampage", 8: "Unstoppable", 12: "Halogen" };
const MAX_TICKS_PER_FRAME = 6;
const MOUSE_SCALE = 0.00075;

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const DOWN_V = { x: 0, y: -1, z: 0 };

/** Map material → impact/footstep surface class. */
const surfaceOf = (m: MaterialId | null): SurfaceKind =>
  m && /metal|trim|container|hazard|glow|drum|pipe|grating|paint|cladding|glass|shutter|ammo|rail/i.test(m) ? "metal" : m && /crate|rubber|pallet|wood/i.test(m) ? "polymer" : "concrete";

/** Pooled per-player interpolation result (no per-frame allocation). */
interface Interp {
  p: PlayerSnapshot;
  pos: THREE.Vector3;
  yaw: number;
  pitch: number;
  crouch: number;
  frame: number;
}

/** Runs one match on the client: input → session → render/HUD/audio. */
export class ClientGame {
  private readonly root: HTMLElement;
  private readonly hud: Hud;
  private readonly scoreboard: Scoreboard;
  private readonly death = new DeathScreen();
  private overlay: HTMLElement | null = null;
  private prev: WorldSnapshot;
  private cur: WorldSnapshot;
  private acc = 0;
  private seq = 0;
  private yaw = 0;
  private pitch = 0;
  private slot: WeaponSlot = 0;
  private adsToggled = false;
  private crouchToggled = false;
  private sprintToggled = false;
  private paused = false;
  private started = false;
  private ended = false;
  private resultsShown = false;
  private readonly avatars = new Map<string, Combatant>();
  private readonly stepDist = new Map<string, number>();
  private readonly lastPos = new Map<string, THREE.Vector3>();
  private killerId: string | null = null;
  private deathTime = 0;
  private shake = 0;
  /** Camera recoil shown on screen: follows the simulated kick over ~30 ms instead of snapping in one tick. */
  private viewRecoilP = 0;
  private viewRecoilY = 0;
  /** Smoothed sun / open-sky at the camera (first-person weapon lighting). */
  private vmSun = 1;
  private vmSky = 1;
  private readonly dmgNums = new DamageNumbers();
  /** Last impact point on each player (anchors damage numbers where the round landed). */
  private readonly lastHitAt = new Map<string, { x: number; y: number; z: number; t: number }>();
  /** Shots per remote shooter (tracer rounds are every other shot on rapid-fire guns). */
  private readonly shotCount = new Map<string, number>();
  private landDip = 0;
  /** Step-up smoothing: the camera eases up over curbs/crates instead of popping. */
  private stepOffset = 0;
  private lastFeetY = 0;
  private landDipV = 0;
  private fovCurrent = 70;
  private fpsSmoothed = 60;
  /** Seconds the dynamic resolution has been pinned near its floor (preset too heavy). */
  private lowResTime = 0;
  private lowResHinted = false;
  private frameMouse: [number, number] = [0, 0];
  /** Small deferred-effect queue (shell ejection on pump/bolt cycle, body falls). */
  private timers: { at: number; fn: () => void }[] = [];
  private clock = 0;
  private connBanner: HTMLElement | null = null;
  private lost = false;
  private resultsTimer: ReturnType<typeof setTimeout> | undefined;
  private unsub: (() => void)[] = [];

  constructor(
    private readonly gfx: GameRenderer,
    private readonly session: Session,
    private readonly settings: Settings,
    private readonly input: Input,
    private readonly audio: AudioEngine,
    uiRoot: HTMLElement,
    private readonly cb: ClientGameCallbacks,
  ) {
    this.cur = session.snapshot();
    this.prev = this.cur;
    const me = this.me(this.cur)!;
    this.yaw = me.yaw;
    this.pitch = 0;
    this.hud = new Hud(settings.data);
    this.scoreboard = new Scoreboard(session.map.name);
    this.root = h("div", { class: "screen", style: "pointer-events:none" }, this.dmgNums.el, this.hud.el, this.death.el, this.scoreboard.el);
    this.dmgNums.enabled = settings.data.damageNumbers;
    uiRoot.append(this.root);
    gfx.showViewmodel = true;

    this.unsub.push(
      input.onPress((a) => this.onAction(a)),
      input.onLockChange((locked) => this.onLockChange(locked)),
      settings.onChange((d) => {
        this.hud.setSettings(d);
        this.dmgNums.enabled = d.damageNumbers;
      }),
    );
    this.showOverlay(clickToPlay("Click to deploy", this.subtitle(), () => this.engage()));
    session.onConnection = (state, detail) => this.onConnection(state, detail);
  }

  private subtitle() {
    const s = this.session;
    return `${s.online ? `${s.title} · ` : ""}${s.map.name} · First to ${this.cur.killLimit}`;
  }

  /** Online connection lifecycle: non-blocking banner while reconnecting, blocking overlay when lost. */
  private onConnection(state: "unstable" | "restored" | "lost", detail?: string) {
    this.connBanner?.remove();
    this.connBanner = null;
    if (state === "unstable") {
      this.connBanner = h("div", { class: "conn-banner" }, h("span", { class: "spinner" }), "Connection unstable — reconnecting…");
      this.root.append(this.connBanner);
    } else if (state === "lost") {
      this.lost = true;
      this.input.enabled = false;
      this.input.exitLock();
      this.showOverlay(
        h(
          "div",
          { class: "overlay" },
          h(
            "div",
            { class: "dialog panel", attrs: { role: "alertdialog" } },
            h("div", { class: "panel-head" }, h("div", null, h("h2", null, "Disconnected"), h("p", null, detail || "The connection to the arena was lost."))),
            h("div", { class: "panel-foot" }, h("button", { class: "btn primary", attrs: { type: "button" }, onclick: () => this.cb.onExit() }, "Back to lobby")),
          ),
        ),
      );
    }
  }

  private me(s: WorldSnapshot) {
    return s.players.find((p) => p.id === this.session.localId);
  }

  // ── Pointer lock / pause flow ──────────────────────────────────────
  private async engage() {
    this.audio.unlock();
    this.audio.startAmbience();
    const ok = await this.input.requestLock();
    if (!ok) this.showOverlay(clickToPlay("Click to resume", "Mouse capture was refused — click again (browsers block re-capture for about a second after Esc)", () => this.engage()));
  }

  /** Dev-only: run the match without pointer lock (automated browser tests). */
  debugStart() {
    this.input.bypassLock = true;
    this.hideOverlay();
    this.input.enabled = true;
    this.paused = false;
    this.started = true;
    this.acc = 0;
  }

  /** Dev-only: inspect state / steer the view from tests. */
  get debug() {
    return {
      snapshot: () => this.cur,
      look: (yaw: number, pitch: number) => {
        this.yaw = yaw;
        this.pitch = pitch;
      },
      view: () => ({ yaw: this.yaw, pitch: this.pitch, fps: this.fpsSmoothed }),
    };
  }

  private onLockChange(locked: boolean) {
    if (this.resultsShown || this.lost) return;
    if (locked) {
      this.hideOverlay();
      this.input.enabled = true;
      this.paused = false;
      this.started = true;
      this.acc = 0;
    } else {
      this.input.enabled = false;
      this.adsToggled = false;
      this.sprintToggled = false;
      if (!this.ended) this.openPause();
    }
  }

  private openPause() {
    this.paused = this.session.canPause;
    this.showOverlay(
      pauseMenu(this.settings, this.input, this.paused, {
        onResume: () => this.engage(),
        onLeave: () => this.cb.onExit(),
        onLoadout: (l) => this.session.setLoadout(l),
      }),
    );
  }

  private showOverlay(el: HTMLElement) {
    this.hideOverlay();
    this.overlay = el;
    el.style.pointerEvents = "auto";
    this.root.append(el);
  }

  private hideOverlay() {
    this.overlay?.remove();
    this.overlay = null;
  }

  // ── Input ──────────────────────────────────────────────────────────
  private onAction(a: Action) {
    if (!this.input.enabled) return;
    const d = this.settings.data;
    switch (a) {
      case "primary":
        this.slot = 0;
        break;
      case "secondary":
        this.slot = 1;
        break;
      case "swap":
        this.slot = this.slot === 0 ? 1 : 0;
        break;
      case "ads":
        if (d.toggleAds) this.adsToggled = !this.adsToggled;
        break;
      case "crouch":
        if (d.toggleCrouch) this.crouchToggled = !this.crouchToggled;
        break;
      case "sprint":
        if (d.toggleSprint) this.sprintToggled = !this.sprintToggled;
        this.crouchToggled = false;
        break;
      case "jump":
        this.crouchToggled = false;
        break;
    }
  }

  private buildCommand(): InputCommand {
    const i = this.input;
    const d = this.settings.data;
    const on = (a: Action) => i.isActive(a);
    const moveZ = (i.isDown("forward") ? 1 : 0) - (i.isDown("back") ? 1 : 0);
    const moveX = (i.isDown("right") ? 1 : 0) - (i.isDown("left") ? 1 : 0);
    if (moveZ <= 0) this.sprintToggled = false;
    let buttons = 0;
    if (on("fire")) buttons |= Btn.Fire;
    if (d.toggleAds ? this.adsToggled : i.isDown("ads")) buttons |= Btn.Ads;
    if (on("jump")) buttons |= Btn.Jump;
    if (d.toggleCrouch ? this.crouchToggled || on("crouch") : on("crouch")) buttons |= Btn.Crouch;
    if (d.toggleSprint ? this.sprintToggled : i.isDown("sprint")) buttons |= Btn.Sprint;
    if (on("reload")) buttons |= Btn.Reload;
    if (on("fireMode")) buttons |= Btn.FireMode;
    if (!this.input.enabled) buttons = 0;
    return {
      seq: ++this.seq,
      moveX: this.input.enabled ? moveX : 0,
      moveZ: this.input.enabled ? moveZ : 0,
      yaw: this.yaw,
      pitch: this.pitch,
      buttons,
      slot: this.slot,
      viewTick: this.cur.tick,
    };
  }

  // ── Frame ──────────────────────────────────────────────────────────
  frame(dt: number) {
    this.fpsSmoothed = lerp(this.fpsSmoothed, 1 / Math.max(1e-4, dt), 0.05);
    if (!this.lowResHinted && this.settings.data.dynamicResolution && this.settings.data.quality !== "low") {
      this.lowResTime = this.gfx.effectiveScale <= 0.62 ? this.lowResTime + dt : 0;
      if (this.lowResTime > 8) {
        this.lowResHinted = true;
        const lower = this.settings.data.quality === "high" ? "Balanced" : "Performance";
        this.hud.info(`Resolution reduced to hold 60 fps. For a sharper picture try the ${lower} preset (Settings › Video)`);
      }
    }
    const d = this.settings.data;
    const meNow = this.curById.get(this.session.localId) ?? this.me(this.cur);

    // Mouse look every frame for minimum latency.
    const [mdx, mdy] = this.input.consumeMouse();
    this.frameMouse = [mdx, mdy];
    if (this.input.enabled && meNow?.alive !== false) {
      const w = meNow ? WEAPONS[meNow.weapon] : WEAPONS.vanta;
      const ads = meNow?.ads ?? 0;
      const zoomScale = 1 + (w.adsFovScale - 1) * ads;
      // Blend into ADS sensitivity with the zoom: a hard switch at 50% ADS made
      // the crosshair speed jump mid-transition.
      const sens = d.sensitivity * MOUSE_SCALE * lerp(1, d.adsSensitivity * Math.max(0.35, zoomScale), ads);
      this.yaw -= mdx * sens;
      this.pitch -= mdy * sens * d.sensitivityY * (d.invertY ? -1 : 1);
      this.pitch = THREE.MathUtils.clamp(this.pitch, -1.53, 1.53);
      const wheel = this.input.consumeWheel();
      if (wheel !== 0) this.slot = this.slot === 0 ? 1 : 0;
    } else {
      this.input.consumeWheel();
    }

    // Fixed-step simulation.
    // Offline: the sim pauses with the menu. Online: the server never pauses, so keep
    // ticking (neutral input while not engaged) to stay in sync.
    const simulate = this.session.online ? !this.lost : this.started && !this.paused && !this.resultsShown;
    if (simulate) {
      this.acc += Math.min(dt, 0.25);
      let n = 0;
      while (this.acc >= TICK_DT && n < MAX_TICKS_PER_FRAME) {
        const events = this.session.tick(this.buildCommand());
        this.input.endTick();
        this.prev = this.cur;
        this.cur = this.session.snapshot();
        this.indexSnapshots();
        this.handleEvents(events);
        this.acc -= TICK_DT;
        n++;
      }
      if (n === MAX_TICKS_PER_FRAME) this.acc = 0;
    }
    const alpha = this.paused ? 1 : THREE.MathUtils.clamp(this.acc / TICK_DT, 0, 1);
    this.renderFrame(dt, alpha);
  }

  private curById = new Map<string, PlayerSnapshot>();
  private prevById = new Map<string, PlayerSnapshot>();
  private interpCache = new Map<string, Interp>();
  private frameNo = 0;

  /** O(1) lookups for the current/previous snapshots (rebuilt once per tick). */
  private indexSnapshots() {
    const t = this.prevById;
    this.prevById = this.curById;
    this.curById = t;
    this.curById.clear();
    for (const p of this.cur.players) this.curById.set(p.id, p);
    if (this.prevById.size === 0) for (const p of this.prev.players) this.prevById.set(p.id, p);
    for (const id of this.interpCache.keys()) if (!this.curById.has(id)) this.interpCache.delete(id);
  }

  private interpPlayer(id: string, alpha: number): Interp | null {
    let e = this.interpCache.get(id);
    if (e && e.frame === this.frameNo) return e;
    const c = this.curById.get(id);
    if (!c) return null;
    const pr = this.prevById.get(id) ?? c;
    const teleported = Math.abs(pr.pos.x - c.pos.x) + Math.abs(pr.pos.z - c.pos.z) > 3 || pr.alive !== c.alive;
    const a = teleported ? 1 : alpha;
    if (!e) {
      e = { p: c, pos: new THREE.Vector3(), yaw: 0, pitch: 0, crouch: 0, frame: -1 };
      this.interpCache.set(id, e);
    }
    e.p = c;
    e.pos.set(lerp(pr.pos.x, c.pos.x, a), lerp(pr.pos.y, c.pos.y, a), lerp(pr.pos.z, c.pos.z, a));
    e.yaw = lerpAngle(pr.yaw, c.yaw, a);
    e.pitch = lerp(pr.pitch, c.pitch, a);
    e.crouch = lerp(pr.crouch, c.crouch, a);
    e.frame = this.frameNo;
    return e;
  }

  /** Eject a casing now or after `delay` s (cycling actions), with a right/up toss. */
  private queueShell(port: THREE.Vector3, weapon: WeaponId, delay: number, local: boolean) {
    const pos = port.clone();
    const spawn = () => {
      const cam = this.gfx.camera;
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
      const up = new THREE.Vector3(0, 1, 0);
      const vel = right.multiplyScalar(local ? 2.4 : 1.6).addScaledVector(up, 1.6 + Math.random() * 0.6);
      vel.x += (Math.random() - 0.5) * 0.4;
      vel.z += (Math.random() - 0.5) * 0.4;
      const ground = this.session.physics.groundBelow({ x: pos.x, y: pos.y, z: pos.z }, 4) ?? pos.y - 1.5;
      this.gfx.effects.shell(pos, vel, ground, weapon);
      if (local) this.audio.shellDrop(0.5 + Math.random() * 0.2, weapon);
    };
    if (delay <= 0) spawn();
    else this.timers.push({ at: this.clock + delay, fn: spawn });
  }

  private renderFrame(dt: number, alpha: number) {
    this.frameNo++;
    this.clock += dt;
    if (this.timers.length) {
      const due = this.timers.filter((t) => t.at <= this.clock);
      if (due.length) {
        this.timers = this.timers.filter((t) => t.at > this.clock);
        for (const t of due) t.fn();
      }
    }
    if (this.curById.size === 0) this.indexSnapshots();
    const d = this.settings.data;
    const cam = this.gfx.camera;
    const local = this.interpPlayer(this.session.localId, alpha);
    if (!local) return;
    const me = local.p;
    const prevMe = this.prevById.get(me.id) ?? me;
    const w = WEAPONS[me.weapon];
    const ads = lerp(prevMe.ads, me.ads, alpha);
    const adsEase = ads * ads * (3 - 2 * ads);

    // Springs.
    this.landDipV += (-60 * this.landDip - 9 * this.landDipV) * dt;
    this.landDip += this.landDipV * dt;
    this.shake = Math.max(0, this.shake - dt * 3);

    // Camera.
    cam.rotation.order = "YXZ";
    if (me.alive) {
      const eye = PLAYER.standEye + (PLAYER.crouchEye - PLAYER.standEye) * local.crouch;
      // Autostep lifts the feet up to 0.45 m in one tick; ease the view through it.
      const dy = local.pos.y - this.lastFeetY;
      if (me.grounded && dy > 0.08 && dy < 0.6) this.stepOffset = Math.max(-0.6, this.stepOffset - dy);
      this.lastFeetY = local.pos.y;
      this.stepOffset *= Math.exp(-dt * 14);
      cam.position.set(local.pos.x, local.pos.y + eye + this.landDip * 0.08 + this.stepOffset, local.pos.z);
      const rp = lerp(prevMe.recoilPitch, me.recoilPitch, alpha);
      const ry = lerp(prevMe.recoilYaw, me.recoilYaw, alpha);
      // The sim applies each kick within one tick; easing it over ~30 ms keeps
      // full-auto from reading as a 10 Hz judder. Converged by the next round.
      const kr = 1 - Math.exp(-dt / 0.03);
      this.viewRecoilP += (rp - this.viewRecoilP) * kr;
      this.viewRecoilY += (ry - this.viewRecoilY) * kr;
      // Shake from smooth noise: per-frame random offsets jitter at the frame rate.
      const sh = d.cameraShake ? this.shake * 0.006 : 0;
      const c = this.clock;
      const nx = Math.sin(c * 37.3) * 0.6 + Math.sin(c * 23.1 + 1.3) * 0.4;
      const ny = Math.sin(c * 41.7 + 2.1) * 0.6 + Math.sin(c * 19.3 + 0.4) * 0.4;
      cam.rotation.set(this.pitch + this.viewRecoilP + nx * sh, this.yaw + this.viewRecoilY + ny * sh, 0);
      this.deathTime = 0;
    } else {
      // Death cam: rise above the body and track the killer.
      this.deathTime += dt;
      const rise = Math.min(1, this.deathTime / 1.2);
      cam.position.set(local.pos.x, local.pos.y + 1.4 + rise * 2.2, local.pos.z);
      const killer = this.killerId ? this.interpPlayer(this.killerId, alpha) : null;
      if (killer && killer.p.alive && killer.p.id !== me.id) {
        tmpV.set(killer.pos.x, killer.pos.y + 1.2, killer.pos.z);
        tmpQ.setFromRotationMatrix(tmpM.lookAt(cam.position, tmpV, UP));
        cam.quaternion.slerp(tmpQ, 1 - Math.exp(-4 * dt));
      } else {
        cam.rotation.x = lerp(cam.rotation.x, -0.6, 1 - Math.exp(-2 * dt));
      }
    }
    const baseV = verticalFov(d.fov);
    const sprintKick = me.sprinting ? 4 : me.sliding ? 7 : 0;
    const fovTarget = baseV * (1 + (w.adsFovScale - 1) * adsEase) + sprintKick * (1 - adsEase);
    this.fovCurrent = lerp(this.fovCurrent, fovTarget, 1 - Math.exp(-18 * dt));
    if (Math.abs(cam.fov - this.fovCurrent) > 0.01) {
      cam.fov = this.fovCurrent;
      cam.updateProjectionMatrix();
    }

    // Avatars.
    for (const p of this.cur.players) {
      if (p.id === this.session.localId) continue;
      let av = this.avatars.get(p.id);
      if (!av) {
        av = createCombatant(p.id, p.color);
        this.avatars.set(p.id, av);
        this.gfx.scene.add(av.root);
      }
      const ip = this.interpPlayer(p.id, alpha)!;
      av.update(p, ip.pos, ip.yaw, ip.pitch, dt);
    }
    for (const [id, av] of this.avatars) {
      if (!this.cur.players.some((p) => p.id === id)) {
        av.dispose();
        this.avatars.delete(id);
      }
    }

    // Footsteps (crouch-walking is silent).
    for (const p of this.cur.players) {
      const pos = tmpV2.set(p.pos.x, p.pos.y, p.pos.z);
      const last = this.lastPos.get(p.id);
      if (!last) {
        this.lastPos.set(p.id, pos.clone());
        continue;
      }
      const moved = Math.hypot(pos.x - last.x, pos.z - last.z);
      last.copy(pos);
      if (!p.alive || !p.grounded || p.sliding || p.crouch > 0.5 || moved > 2) continue;
      const acc = (this.stepDist.get(p.id) ?? 0) + moved;
      const stride = p.sprinting ? 2.6 : 2.1;
      if (acc > stride) {
        this.stepDist.set(p.id, 0);
        const ground = surfaceOf(this.session.physics.materialAt({ x: p.pos.x, y: p.pos.y + 0.3, z: p.pos.z }, DOWN_V, 0.6));
        this.audio.footstep(p.id === this.session.localId ? null : p.pos, p.sprinting, ground === "flesh" ? "concrete" : ground);
      } else this.stepDist.set(p.id, acc);
    }

    // Viewmodel: lit like the spot you're standing in (shadow, roof, tunnel).
    const vm = this.gfx.viewmodel!;
    const field = this.gfx.ambient;
    if (field && me.alive) {
      const cover = field.coverAt(cam.position.x, local.pos.y, cam.position.z);
      this.audio.setEnclosure(cover);
      tmpV.copy(this.gfx.env.sun.position).normalize();
      const sun = field.sunVisibility(cam.position, tmpV) * (1 - cover);
      const sky = 1 - cover * 0.8;
      this.vmSun += (sun - this.vmSun) * (1 - Math.exp(-dt * 7));
      this.vmSky += (sky - this.vmSky) * (1 - Math.exp(-dt * 5));
      vm.setAmbient(this.vmSun, this.vmSky);
    }
    vm.update(
      dt,
      {
        weapon: me.weapon,
        ads,
        sprinting: me.sprinting,
        sliding: me.sliding,
        speed: Math.hypot(me.vel.x, me.vel.z),
        grounded: me.grounded,
        reload: me.reload,
        draw: me.draw,
        alive: me.alive,
      },
      this.frameMouse[0],
      this.frameMouse[1],
      d.viewBob,
    );

    this.gfx.effects.update(dt);
    cam.updateMatrixWorld();
    this.dmgNums.update(dt, cam, window.innerWidth, window.innerHeight);

    // Audio listener.
    cam.getWorldDirection(tmpV);
    this.audio.setListener(cam.position, tmpV);

    this.gfx.setLowHealth(me.alive && me.health < 35 ? 1 - me.health / 35 : 0);

    // HUD.
    const spreadRad = lerp(prevMe.spread, me.spread, alpha);
    const spreadPx = (Math.tan(spreadRad) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) * (window.innerHeight / 2);
    const scoped = w.scoped ? THREE.MathUtils.clamp((ads - 0.85) / 0.15, 0, 1) : 0;
    this.hud.update(
      {
        me,
        snap: this.cur,
        spreadPx,
        fps: this.fpsSmoothed,
        perf: { scale: this.gfx.effectiveScale, gpuMs: this.gfx.gpuMs },
        net: this.session.netStats?.() ?? null,
        target: me.alive ? this.findTarget(alpha) : null,
        scoped,
        crosshairVisible: me.alive && ads < 0.5 && !me.sprinting,
        view: { x: cam.position.x, z: cam.position.z, yaw: this.yaw },
      },
      dt,
    );
    this.scoreboard.update(this.input.enabled && this.input.isDown("scoreboard"), this.cur, this.session.localId);
    if (this.resultsShown && this.overlay) {
      const cd = this.overlay.querySelector<HTMLElement>("[data-countdown]");
      if (cd) cd.textContent = String(Math.max(0, Math.ceil(this.cur.nextMatchIn ?? 0)));
    }
    if (!me.alive) this.death.update(me.respawnIn);
  }

  /** Enemy under the crosshair (for the name/health tag). */
  private findTarget(alpha: number) {
    const cam = this.gfx.camera;
    const o = { x: cam.position.x, y: cam.position.y, z: cam.position.z };
    cam.getWorldDirection(tmpV);
    const dir = { x: tmpV.x, y: tmpV.y, z: tmpV.z };
    const mapHit = this.session.physics.castRay(o, dir, 120);
    let best = mapHit ? mapHit.toi : 120;
    let target: PlayerSnapshot | null = null;
    for (const p of this.cur.players) {
      if (p.id === this.session.localId || !p.alive) continue;
      const ip = this.interpPlayer(p.id, alpha)!;
      const r = hitTestPose({ x: ip.pos.x, y: ip.pos.y, z: ip.pos.z, crouch: ip.crouch, alive: true }, o, dir, best);
      if (r && r.t < best) {
        best = r.t;
        target = p;
      }
    }
    return target ? { name: target.name, health: target.health, color: target.color } : null;
  }

  // ── Events ─────────────────────────────────────────────────────────
  private handleEvents(events: GameEvent[]) {
    const lid = this.session.localId;
    const fx = this.gfx.effects;
    const find = (id: string) => this.cur.players.find((p) => p.id === id);
    for (const e of events) {
      switch (e.type) {
        case "shot": {
          const local = e.shooter === lid;
          const from = new THREE.Vector3();
          const cam = this.gfx.camera;
          cam.getWorldDirection(tmpV2);
          if (local) {
            const vm = this.gfx.viewmodel!;
            vm.onShot();
            vm.muzzleViewSpace(from).applyMatrix4(cam.matrixWorld);
            this.audio.shot(e.weapon, null);
            if (e.weapon === "breaker" || e.weapon === "lance") this.audio.pump(e.weapon);
            fx.muzzleFlash(from, 0.01, true);
            fx.muzzleSmoke(from, tmpV2, e.weapon === "breaker" ? 2 : e.weapon === "ravager" ? 1.6 : e.weapon === "lance" ? 1.4 : 0.5);
            // Brass leaves the port to the right (pump/bolt guns eject when cycled).
            const port = vm.ejectViewSpace(new THREE.Vector3()).applyMatrix4(cam.matrixWorld);
            this.queueShell(port, e.weapon, e.weapon === "breaker" ? 0.33 : e.weapon === "lance" ? 0.45 : 0, true);
          } else {
            const av = this.avatars.get(e.shooter);
            av?.onShot();
            if (av) from.copy(av.muzzleWorld);
            else from.set(e.origin.x, e.origin.y - 0.2, e.origin.z);
            fx.muzzleFlash(from, e.weapon === "breaker" || e.weapon === "ravager" ? 1.4 : 1, true);
            this.audio.shot(e.weapon, e.origin);
            if (av && from.distanceToSquared(cam.position) < 30 * 30) {
              tmpV.set(e.origin.x - from.x, 0, e.origin.z - from.z).normalize().negate();
              fx.muzzleSmoke(from, tmpV, e.weapon === "breaker" || e.weapon === "ravager" ? 1.5 : 0.4);
              this.queueShell(from, e.weapon, 0, false);
            }
            this.audio.flyby(e.origin, e.impacts, cam.position);
          }
          const pellets = e.impacts.length;
          // You don't see your own rounds (impacts + damage numbers show where they land).
          // Other players: a tracer every other round on rapid-fire guns, two per shotgun blast.
          let tracerMask = 0;
          if (!local && this.settings.data.tracers) {
            const nShot = (this.shotCount.get(e.shooter) ?? 0) + 1;
            this.shotCount.set(e.shooter, nShot);
            const rapid = e.weapon === "vanta" || e.weapon === "sting";
            if (pellets > 3) tracerMask = 1 | (1 << Math.floor(pellets / 2));
            else if (!rapid || nShot % 2 === 1) tracerMask = 1;
          }
          e.impacts.forEach((imp, i) => {
            const to = new THREE.Vector3(imp.point.x, imp.point.y, imp.point.z);
            if (tracerMask & (1 << i)) fx.tracer(from, to, 0xffc890);
            if (imp.playerId) this.lastHitAt.set(imp.playerId, { x: imp.point.x, y: imp.point.y, z: imp.point.z, t: this.clock });
            if (!imp.hit) return;
            const n = new THREE.Vector3(imp.normal.x, imp.normal.y, imp.normal.z);
            const heavy = pellets > 3 ? 0.4 : e.weapon === "lance" ? 2 : 1;
            if (imp.playerId) fx.impact(to, n, "flesh", imp.headshot ? 2 : heavy);
            else {
              const kind = surfaceOf(this.session.physics.materialAt({ x: to.x + n.x * 0.05, y: to.y + n.y * 0.05, z: to.z + n.z * 0.05 }, { x: -n.x, y: -n.y, z: -n.z }, 0.2));
              fx.impact(to, n, kind, heavy);
              if (i === 0 || pellets <= 3) this.audio.impact(kind, imp.point, cam.position);
            }
          });
          break;
        }
        case "damage":
          if (e.attacker === lid && e.victim !== lid) {
            this.hud.hit(e.headshot ? "head" : "body");
            this.audio.hitMarker(e.headshot);
            // Number at the impact point (predicted hit), else on the victim's body.
            const at = this.lastHitAt.get(e.victim);
            if (at && this.clock - at.t < 0.6) tmpV.set(at.x, at.y, at.z);
            else {
              const ip = this.interpCache.get(e.victim);
              const v = find(e.victim);
              if (ip) tmpV.copy(ip.pos);
              else if (v) tmpV.set(v.pos.x, v.pos.y, v.pos.z);
              else tmpV.set(e.from.x, e.from.y, e.from.z);
              tmpV.y += e.headshot ? 1.62 : 1.15;
            }
            this.dmgNums.add(e.victim, tmpV, e.amount, e.headshot, e.health <= 0);
          }
          if (e.victim === lid) {
            this.hud.damageFrom(e.from.x, e.from.z, e.amount);
            this.audio.hurt();
            this.shake = Math.min(1, this.shake + e.amount / 40);
            this.gfx.hurt(e.amount / 55);
          }
          break;
        case "kill": {
          const killer = find(e.killer);
          const victim = find(e.victim);
          this.hud.killFeed(killer, victim, e.weapon, e.headshot, e.killer === lid || e.victim === lid);
          if (victim && this.avatars.has(victim.id)) {
            const at = new THREE.Vector3(victim.pos.x, victim.pos.y, victim.pos.z);
            this.timers.push({ at: this.clock + 0.45, fn: () => fx.bodyFall(at) });
          }
          if (e.killer === lid && e.victim !== lid) {
            this.hud.hit("kill");
            this.audio.kill();
            this.hud.notice(e.headshot ? "Headshot" : "Eliminated", `${victim?.name ?? ""}  +${e.headshot ? 125 : 100}`);
            const s = STREAKS[e.streak];
            if (s) this.hud.notice(s, `${e.streak} kill streak`, true);
          }
          if (e.victim === lid) {
            this.killerId = e.killer;
            this.death.show(killer, e.weapon, e.headshot, e.killer === lid);
            this.audio.death();
            this.adsToggled = false;
          }
          break;
        }
        case "assist":
          if (e.player === lid) this.hud.notice("Assist", "+50");
          break;
        case "spawn":
          if (e.player === lid) {
            this.yaw = e.yaw;
            this.pitch = 0;
            this.viewRecoilP = this.viewRecoilY = 0;
            this.slot = 0;
            this.killerId = null;
            this.adsToggled = this.crouchToggled = this.sprintToggled = false;
            this.death.hide();
            this.audio.spawn();
          }
          this.lastPos.delete(e.player);
          break;
        case "reload":
          if (e.player === lid) this.audio.reload(e.weapon, WEAPONS[e.weapon].reloadTime);
          break;
        case "dryfire":
          if (e.player === lid) this.audio.dryFire();
          break;
        case "firemode":
          if (e.player === lid) {
            this.audio.selector();
            this.hud.fireModeChanged();
          }
          break;
        case "jump":
          if (e.player === lid) this.audio.jump();
          break;
        case "land":
          if (e.player === lid) {
            this.audio.land(e.speed, null);
            this.gfx.viewmodel!.onLand(e.speed);
            this.landDipV -= Math.min(10, e.speed) * 0.9;
          } else {
            const p = find(e.player);
            if (p) this.audio.land(e.speed, p.pos);
          }
          break;
        case "slide":
          if (e.player === lid) this.audio.slide();
          break;
        case "match":
          if (e.phase === "ended") this.endMatch();
          else if (e.phase === "live" && this.ended) this.nextMatch();
          break;
        case "joined":
          if (e.player !== lid) this.hud.info(`${e.name} joined`);
          break;
        case "left":
          this.hud.info(`${e.name} left`);
          break;
      }
    }
  }

  private endMatch() {
    if (this.ended) return;
    this.ended = true;
    this.resultsTimer = setTimeout(() => {
      if (!this.ended) return;
      this.resultsShown = true;
      this.input.enabled = false;
      this.input.exitLock();
      this.death.hide();
      this.gfx.showViewmodel = false;
      this.showOverlay(
        resultsScreen(this.cur, this.session.localId, {
          onPlayAgain: () => this.cb.onPlayAgain(),
          onMenu: () => this.cb.onExit(),
          online: this.session.online,
        }),
      );
    }, 2200);
  }

  /** Online: the server started the next round after intermission. */
  private nextMatch() {
    this.ended = false;
    this.resultsShown = false;
    clearTimeout(this.resultsTimer);
    this.hud.reset();
    this.death.hide();
    this.gfx.showViewmodel = true;
    this.hud.notice("New match", `First to ${this.cur.killLimit}`, true);
    if (!this.input.locked) this.showOverlay(clickToPlay("Click to deploy", this.subtitle(), () => this.engage()));
    else this.hideOverlay();
  }

  /** Tear down everything this match created. */
  dispose() {
    clearTimeout(this.resultsTimer);
    this.session.onConnection = undefined;
    for (const u of this.unsub) u();
    this.input.enabled = false;
    this.input.exitLock();
    for (const av of this.avatars.values()) av.dispose();
    this.avatars.clear();
    this.gfx.effects.clear();
    this.gfx.showViewmodel = false;
    this.root.remove();
    this.session.dispose();
  }
}

