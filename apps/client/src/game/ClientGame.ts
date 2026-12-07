import * as THREE from "three";
import { Btn, HITBOX, LOADOUT_WEAPONS, MOVE, PLAYER, TEAM_NAMES, TICK_DT, WEAPONS, teamIndex, hitTestPose, headCenter, SLIDE_BODY_DROP, lerp, lerpAngle, type GameEvent, type InputCommand, type MaterialId, type PlayerSnapshot, type WeaponId, type MatchPhase, type WorldSnapshot, isTeamMode } from "@halogen/shared";
import type { AudioEngine } from "../audio/AudioEngine";
import type { Input } from "../core/Input";
import { MoveTuning } from "../core/MoveTuning";
import { PAD_TURN_RATE, type PadMenuKey } from "../core/Gamepad";
import { padNavigate } from "../ui/PadNav";
import { bindingLabel, verticalFov, type Action, type Quality, type Settings } from "../core/Settings";
import { createCombatant, type Combatant } from "../render/Combatant";
import type { SurfaceKind } from "../render/Effects";
import { FX_LAYER, type GameRenderer } from "../render/GameRenderer";
import type { Session } from "../session/Session";
import { DamageNumbers } from "../ui/DamageNumbers";
import { Nameplates } from "../ui/Nameplates";
import { ObjectiveMarkers, teamName } from "../ui/ObjectiveMarkers";
import { ObjectiveView } from "../render/ObjectiveView";
import { h, toggleClass } from "../ui/dom";
import { HEADSHOT_XP, recordMatch } from "../core/Career";
import { Hud } from "../ui/Hud";
import { Minimap, type RadarPlayer } from "../ui/Minimap";
import { MatchLobby } from "../ui/MatchLobby";
import { clickToPlay, DeathScreen, pauseMenu, resultsScreen } from "../ui/Overlays";
import { Scoreboard } from "../ui/Scoreboard";
import { TeamPick } from "../ui/TeamPick";

export interface ClientGameCallbacks {
  onExit: () => void;
  /** The group's match is over and its lobby is open again: go back to the private lobby screen. */
  onGroupLobby?: () => void;
  onPlayAgain: () => void;
}

const STREAKS: Record<number, string> = { 3: "On a roll", 5: "Rampage", 8: "Unstoppable", 12: "Halogen" };
const MAX_TICKS_PER_FRAME = 6;
const MOUSE_SCALE = 0.00075;
/** Scratch for the debug hitbox overlay. */
const _dbgHead = { x: 0, y: 0, z: 0 };

/**
 * Third-person camera, relative to the eye: right, up and back (m). Close to centre so the operator stands in front of
 * you (a wide shoulder offset pushed it to the left of the screen with its gun hidden behind it), and a little
 * higher and nearer so the gun in hand reads while running.
 */
const TP_RIGHT = 0.4;
const TP_UP = 0.5;
/** Third-person camera: distance kept from walls, and the offsets of the clearance rays around its line (m). */
const CAMERA_GAP = 0.25;
const CAMERA_PROBES: readonly (readonly [number, number, number])[] = [[0, 0, 0], [0.18, 0, 0], [-0.18, 0, 0], [0, 0.18, 0], [0, -0.18, 0], [0, 0, 0.18], [0, 0, -0.18]];
const TP_BACK = 2.9;
const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
const DOWN_V = { x: 0, y: -1, z: 0 };

/** Clamp `c` into the range between 0 and `v` (either sign). */
const within = (c: number, v: number) => (v >= 0 ? Math.min(Math.max(c, 0), v) : Math.max(Math.min(c, 0), v));
/**
 * How much of the recoil that just recovered (v0 → v1) the player had already
 * countered (`c`, same sign as v0): that part is returned to the aim.
 */
const recovered = (v0: number, v1: number, c: number) =>
  v0 > 0 ? Math.max(0, Math.min(v0 - Math.max(v1, 0), c)) : v0 < 0 ? Math.min(0, Math.max(v0 - Math.min(v1, 0), c)) : 0;

/** Map material → impact/footstep surface class. */
const surfaceOf = (m: MaterialId | null): SurfaceKind =>
  m && /metal|trim|container|hazard|glow|drum|pipe|grating|paint|cladding|ribbed|roofTile|glass|shutter|ammo|rail/i.test(m) ? "metal" : m && /crate|rubber|pallet|wood/i.test(m) ? "polymer" : "concrete";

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
  private adsToggled = false;
  private crouchToggled = false;
  private sprintToggled = false;
  /** Third-person: the local operator's body, eased camera distance and the aim sent to the sim. */
  private selfAvatar: Combatant | null = null;
  private selfAvatarColor = -1;
  private tpDist = 2.6;
  private tpBlend = 0;
  private aimYaw = 0;
  private aimPitch = 0;
  private aimCorrected = false;
  private paused = false;
  private started = false;
  private ended = false;
  private resultsShown = false;
  private readonly avatars = new Map<string, Combatant>();
  private readonly stepDist = new Map<string, number>();
  private readonly lastPos = new Map<string, THREE.Vector3>();
  private killerId: string | null = null;
  private deathTime = 0;
  /** The killer whose eyes the camera sits in while you are down. */
  private spectated: string | null = null;
  /** The killer's body, hidden while their view is shown. */
  private hiddenAvatar: string | null = null;
  /**
   * Camera recoil shown on screen. It eases (~25 ms) toward the sim's newest
   * recoil, which is exactly what the next round is fired with, so the
   * crosshair centre stays where the bullets go.
   */
  private viewRecoilP = 0;
  private viewRecoilY = 0;
  /**
   * Recoil the player has already countered with the mouse (same sign as the
   * recoil, never larger). When the kick recovers after a burst, this part is
   * handed back to the aim so recovery never drags the view past the point the
   * player pulled to (no "overshoot below the target" after a spray).
   */
  private recoilCompP = 0;
  private recoilCompY = 0;
  /** Clock time of the local player's last shot (recovery hand-back waits for the spray to end). */
  private lastShotAt = -1e9;
  /** Crosshair spread (radians), eased so bloom grows/shrinks smoothly instead of in tick steps. */
  private spreadView = 0;
  /** Crosshair kick: jumps on each of your shots and decays (feel only, the sim spread is unchanged). */
  private crosshairKick = 0;
  /** Smoothed sun / open-sky at the camera (first-person weapon lighting). */
  private vmSun = 1;
  private vmSky = 1;
  private readonly dmgNums = new DamageNumbers();
  private readonly plates: Nameplates;
  private readonly markers = new ObjectiveMarkers();
  private readonly objectiveView: ObjectiveView;
  private readonly minimap = new Minimap();
  private readonly radar: RadarPlayer[] = [];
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
  /** Rolling frame times (ms) for the FPS readout: average and 95th percentile, refreshed twice a second. */
  private readonly frameTimes = new Float32Array(120);
  private frameTimeN = 0;
  private frameTimeAt = 0;
  private frameStats = { avg: 0, p95: 0 };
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
  /** Pre-match lobby overlay (online lobby rooms, phase "waiting"); built on first use. */
  private lobby: MatchLobby | null = null;
  /** Phase the UI last reacted to (lobby ⇄ live transitions). */
  private phaseSeen: MatchPhase;
  /** "Pre-match lobby" strip while walking around in phase "waiting". */
  private readonly lobbyBanner = h("div", { class: "lobby-banner hidden" }, h("b", null, "Group lobby"), h("span", null, "Esc · teams, start or leave group"));
  /** Team-pick screen for a live match joined from a room card / arena code; built on first use. */
  private teamPick: TeamPick | null = null;
  /** The UI is in team-pick mode (local player `pending`, outside the pre-match lobby). */
  private pendingSeen = false;
  /** Overview camera clock while picking a team. */
  private overviewTime = 0;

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
    this.root = h("div", { class: "screen", style: "pointer-events:none" }, this.dmgNums.el, this.hud.el, this.death.el, this.scoreboard.el, this.lobbyBanner);
    this.dmgNums.enabled = settings.data.damageNumbers;
    this.plates = new Nameplates(session.physics, (id) => this.interpCache.get(id));
    this.root.prepend(this.plates.el);
    this.root.prepend(this.markers.el);
    this.root.append(this.markers.status);
    this.objectiveView = new ObjectiveView(this.gfx.scene);
    this.minimap.setMap(session.map);
    this.minimap.visible = settings.data.minimap;
    this.hud.el.append(this.minimap.el, this.speedo, this.slideHint);
    uiRoot.append(this.root);
    gfx.showViewmodel = true;

    this.unsub.push(
      input.onPress((a) => this.onAction(a)),
      input.onLockChange((locked) => this.onLockChange(locked)),
      input.onPadMenu((k) => this.onPadMenu(k)),
      settings.onChange((d) => {
        this.hud.setSettings(d);
        this.dmgNums.enabled = d.damageNumbers;
        this.minimap.visible = d.minimap;
      }),
    );
    // Gun in hand: the one picked in the lobby; keys 1-5 and the wheel take another out.
    this.wantWeapon = Math.max(0, LOADOUT_WEAPONS.indexOf(settings.data.loadout.weapon));
    const onKey = (e: KeyboardEvent) => {
      if (!this.input.enabled || e.repeat) return;
      const n = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      if (n && Number(n[1]) <= LOADOUT_WEAPONS.length) this.pickWeapon(Number(n[1]) - 1);
    };
    let wheelAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!this.input.enabled || Math.abs(e.deltaY) < 1) return;
      const now = performance.now();
      if (now - wheelAt < 140) return;
      wheelAt = now;
      const n = LOADOUT_WEAPONS.length;
      this.pickWeapon((this.wantWeapon + (e.deltaY > 0 ? 1 : -1) + n) % n);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: true });
    this.unsub.push(
      () => window.removeEventListener("keydown", onKey),
      () => window.removeEventListener("wheel", onWheel),
    );
    this.phaseSeen = this.cur.phase;
    this.pendingSeen = this.pickingTeam(me);
    if (this.cur.phase === "waiting") this.showLobby();
    else if (this.pendingSeen) this.enterPending();
    else this.showOverlay(clickToPlay("Click to deploy", this.subtitle(), () => this.engage()));
    session.onConnection = (state, detail) => this.onConnection(state, detail);
  }

  /** Index into LOADOUT_WEAPONS of the gun the player wants in hand (sent with every command). */
  private wantWeapon = 0;

  private pickWeapon(i: number) {
    const id = LOADOUT_WEAPONS[i];
    if (!id || i === this.wantWeapon) return;
    this.wantWeapon = i;
    // The next match starts with it too.
    this.settings.update((d) => (d.loadout = { weapon: id }));
    this.hud.info(`${i + 1} · ${WEAPONS[id].name}`);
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
    // Became pending while the request was in flight: the team pick stays up.
    if (!ok && this.pendingSeen) this.showTeamPick();
    else if (!ok) this.showOverlay(clickToPlay("Click to resume", "Mouse capture was refused — click again (browsers block re-capture for about a second after Esc)", () => this.engage()));
  }

  /** Dev-only: run the match without pointer lock (automated browser tests). */
  /** Short HUD notice (used by the app, e.g. "new version ready"). */
  notify(text: string) {
    this.hud.info(text);
  }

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
      /** Wireframe hit areas over every remote player (what bullets test against). */
      hitboxes: (on = true) => {
        this.hitboxViz?.removeFromParent();
        this.hitboxViz = null;
        if (!on) return;
        this.hitboxViz = new THREE.Group();
        this.hitboxViz.layers.set(FX_LAYER);
        this.gfx.scene.add(this.hitboxViz);
      },
    };
  }

  /** Dev: wireframe hitboxes (head sphere + body capsule) at each remote player's render pose. */
  private hitboxViz: THREE.Group | null = null;
  private updateHitboxViz(alpha: number) {
    const g = this.hitboxViz;
    if (!g) return;
    const mat = (c: number) => new THREE.MeshBasicMaterial({ color: c, wireframe: true, depthTest: false, transparent: true, opacity: 0.8 });
    let n = 0;
    for (const p of this.cur.players) {
      if (p.id === this.session.localId || !p.alive || p.pending) continue;
      const ip = this.interpPlayer(p.id, alpha);
      if (!ip) continue;
      let head = g.children[n * 2] as THREE.Mesh | undefined;
      let body = g.children[n * 2 + 1] as THREE.Mesh | undefined;
      if (!head || !body) {
        head = new THREE.Mesh(new THREE.SphereGeometry(HITBOX.headRadius, 10, 8), mat(0xffd000));
        body = new THREE.Mesh(new THREE.CylinderGeometry(HITBOX.bodyRadius, HITBOX.bodyRadius, 1, 12, 1, true), mat(0x00e0ff));
        for (const m of [head, body]) {
          m.layers.set(FX_LAYER);
          m.renderOrder = 10;
          g.add(m);
        }
      }
      const c = ip.crouch;
      const hc = headCenter({ x: ip.pos.x, y: ip.pos.y, z: ip.pos.z, crouch: c, alive: true, vx: p.vel.x, vz: p.vel.z, slide: p.sliding ? 1 : 0 }, _dbgHead);
      head.position.set(hc.x, hc.y, hc.z);
      const top = HITBOX.bodyTopStand + (HITBOX.bodyTopCrouch - HITBOX.bodyTopStand) * c - (p.sliding ? SLIDE_BODY_DROP : 0);
      body.scale.set(1, top - HITBOX.bodyBottom, 1);
      body.position.set(ip.pos.x, ip.pos.y + (HITBOX.bodyBottom + top) / 2, ip.pos.z);
      head.visible = body.visible = true;
      n++;
    }
    for (let i = n * 2; i < g.children.length; i++) g.children[i].visible = false;
  }

  /** Controller: Start opens / closes the pause menu; the D-pad, stick, A and B drive overlays. */
  private onPadMenu(k: PadMenuKey) {
    if (this.input.enabled) {
      if (k === "start") this.input.exitLock();
      return;
    }
    const ov = this.overlay;
    if (!ov) return;
    const pause = ov.querySelector('[aria-label="Pause menu"]');
    if ((k === "start" || k === "back") && pause) {
      ov.querySelector<HTMLElement>(".btn.primary")?.click();
      return;
    }
    padNavigate(ov, k);
  }

  private onLockChange(locked: boolean) {
    if (this.resultsShown || this.lost) return;
    if (locked && this.pendingSeen) {
      // Not in the match yet (e.g. a "Click to deploy" request resolved after the
      // pending flag arrived): keep the team pick up; the unlock re-shows it.
      this.input.exitLock();
      return;
    }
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
      if (this.ended && !this.pendingSeen) return;
      // Not in the match yet: back to the team pick. Esc in the pre-match lobby brings
      // back the team / start screen instead of the pause menu.
      if (this.pendingSeen) this.showTeamPick();
      else if (this.cur.phase === "waiting") this.showLobby();
      else this.openPause();
    }
  }

  // ── Pre-match lobby (online lobby rooms) ───────────────────────────
  private showLobby() {
    this.lobby ??= new MatchLobby(this.session, {
      onPlay: () => this.engage(),
      onMenu: () => this.openPause(true),
      onLeave: () => this.cb.onExit(),
    });
    this.lobby.reset();
    this.lobby.update(this.cur);
    this.showOverlay(this.lobby.el);
  }

  /** React to lobby ⇄ live phase changes (after each tick's snapshot). */
  private syncPhase() {
    const phase = this.cur.phase;
    if (phase === this.phaseSeen || this.lost) return;
    const was = this.phaseSeen;
    this.phaseSeen = phase;
    if (phase === "waiting") {
      // A lobby room back from results (or a fresh lobby): same teams, pick again / rematch.
      this.ended = false;
      this.resultsShown = false;
      clearTimeout(this.resultsTimer);
      this.hud.reset();
    this.minimap.reset();
      this.death.hide();
      this.gfx.showViewmodel = true;
      if (this.session.online && this.cb.onGroupLobby && was !== "waiting") {
        // The group's lobby lives on the menu's private lobby screen, not in a window over the arena.
        this.cb.onGroupLobby();
        return;
      }
      if (!this.input.engaged) this.showLobby();
      else this.hideOverlay();
    } else if (phase === "live" && was === "waiting") {
      this.hud.notice("Match started", `First to ${this.cur.killLimit}`, true);
      if (this.input.engaged) this.hideOverlay();
      else this.showOverlay(clickToPlay("Click to deploy", `Match started · ${this.subtitle()}`, () => this.engage()));
    }
  }

  // ── Team pick (joined a live match: not spawned until a side is chosen) ──
  /** True while the local player waits on the team-pick screen (the pre-match lobby has its own). */
  private pickingTeam(me: PlayerSnapshot | undefined) {
    return me?.pending === true && this.cur.phase !== "waiting";
  }

  private showTeamPick() {
    this.teamPick ??= new TeamPick(this.session, {
      onMenu: () => this.openPause(false, true),
      onLeave: () => this.cb.onExit(),
    });
    this.teamPick.reset();
    this.teamPick.update(this.cur);
    this.showOverlay(this.teamPick.el);
  }

  /** Became pending: release the mouse, hide combat UI, fly the overview camera, show the team pick. */
  private enterPending() {
    this.death.hide();
    this.hud.setPending(true);
    this.gfx.showViewmodel = false;
    this.adsToggled = this.crouchToggled = this.sprintToggled = false;
    this.overviewTime = 0;
    this.audio.cancelReload();
    if (this.input.engaged) this.input.exitLock();
    this.teamPick?.reset(true);
    this.showTeamPick();
  }

  /** Deployed (or the arena went back to its lobby): normal flow from here. */
  private leavePending() {
    this.hud.setPending(false);
    this.gfx.showViewmodel = !this.resultsShown;
    const pickOpen = !!this.teamPick && this.overlay === this.teamPick.el;
    if (this.cur.phase === "waiting") {
      if (pickOpen || !this.overlay) this.showLobby();
      return;
    }
    const me = this.curById.get(this.session.localId);
    const team = isTeamMode(this.cur.mode) && me ? teamIndex(me.color) : -1;
    this.hud.notice(team >= 0 ? `Joined ${TEAM_NAMES[team]}` : "Joined the match", `First to ${this.cur.killLimit}`, true);
    if (this.cur.phase === "ended") {
      // Deployed during intermission: wait on the results screen like everyone else
      // (its countdown runs; the next round's "live" event brings click-to-deploy).
      this.ended = true;
      clearTimeout(this.resultsTimer);
      if (pickOpen || !this.overlay) this.showResults();
      return;
    }
    if (this.input.engaged) this.hideOverlay();
    else if (pickOpen || !this.overlay) this.showOverlay(clickToPlay("Click to deploy", `${team >= 0 ? `${TEAM_NAMES[team]} · ` : ""}${this.subtitle()}`, () => this.engage()));
  }

  /** React to pending ⇄ in-match changes (after each tick's snapshot). */
  private syncPending() {
    if (this.lost) return;
    const p = this.pickingTeam(this.curById.get(this.session.localId));
    if (p === this.pendingSeen) return;
    this.pendingSeen = p;
    if (p) this.enterPending();
    else this.leavePending();
  }

  /** Slow flight between the map's showcase views while picking a team (no allocation). */
  private overviewCamera(dt: number) {
    this.overviewTime += dt;
    const cam = this.gfx.camera;
    const pts = this.session.map.showcase;
    if (pts.length === 0) {
      const r = this.session.map.halfSize;
      cam.position.set(Math.sin(this.overviewTime * 0.04) * r, r * 0.45, Math.cos(this.overviewTime * 0.04) * r);
      tmpV.set(0, 2, 0);
    } else {
      const t = (this.overviewTime / 14) % pts.length;
      const i = Math.floor(t);
      const f = t - i;
      const e = f * f * (3 - 2 * f);
      const a = pts[i],
        b = pts[(i + 1) % pts.length];
      cam.position.set(a.pos.x + (b.pos.x - a.pos.x) * e, a.pos.y + (b.pos.y - a.pos.y) * e, a.pos.z + (b.pos.z - a.pos.z) * e);
      tmpV.set(a.look.x + (b.look.x - a.look.x) * e, a.look.y + (b.look.y - a.look.y) * e, a.look.z + (b.look.z - a.look.z) * e);
    }
    cam.lookAt(tmpV);
    if (cam.fov !== 55) {
      cam.fov = 55;
      cam.updateProjectionMatrix();
    }
  }

  private openPause(fromLobby = false, fromTeamPick = false) {
    this.paused = this.session.canPause;
    this.showOverlay(
      pauseMenu(this.settings, this.input, this.paused, {
        resumeLabel: fromLobby ? "Back to lobby" : fromTeamPick ? "Back to team select" : undefined,
        onResume: () => (this.pendingSeen ? this.showTeamPick() : fromLobby && this.cur.phase === "waiting" ? this.showLobby() : this.engage()),
        onLeave: () => this.cb.onExit(),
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
    if (a === "fire") this.latchFireAim();
    switch (a) {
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
      case "view":
        this.settings.update((s) => (s.thirdPerson = !s.thirdPerson));
        this.hud.info(this.settings.data.thirdPerson ? "Third-person camera" : "First-person camera");
        break;
    }
  }

  private buildCommand(): InputCommand {
    const i = this.input;
    const d = this.settings.data;
    const on = (a: Action) => i.isActive(a);
    let moveZ = (i.isDown("forward") ? 1 : 0) - (i.isDown("back") ? 1 : 0);
    let moveX = (i.isDown("right") ? 1 : 0) - (i.isDown("left") ? 1 : 0);
    if (i.enabled && i.pad.connected) {
      // Left stick: analog (the sim scales speed by the input magnitude); keys still add on top.
      moveX += i.pad.moveX;
      moveZ += i.pad.moveZ;
      const m = Math.hypot(moveX, moveZ);
      if (m > 1) {
        moveX /= m;
        moveZ /= m;
      }
    }
    if (moveZ <= 0) this.sprintToggled = false;
    let buttons = 0;
    if (on("fire")) buttons |= Btn.Fire;
    if (d.toggleAds ? this.adsToggled : i.isDown("ads")) buttons |= Btn.Ads;
    if (on("jump")) buttons |= Btn.Jump;
    if (d.toggleCrouch ? this.crouchToggled || on("crouch") : on("crouch")) buttons |= Btn.Crouch;
    // Shift = slide dash (running is already full speed; the sim takes the press edge).
    if (i.isDown("sprint")) buttons |= Btn.Slide;
    if (on("reload")) buttons |= Btn.Reload;
    if (on("fireMode")) buttons |= Btn.FireMode;
    if (!this.input.enabled) buttons = 0;
    const click = this.fireAim && on("fire") ? this.fireAim : null;
    this.fireAim = null;
    return {
      seq: ++this.seq,
      moveX: this.input.enabled ? moveX : 0,
      moveZ: this.input.enabled ? moveZ : 0,
      yaw: click ? click.yaw : this.aimCorrected ? this.aimYaw : this.yaw,
      pitch: click ? click.pitch : this.aimCorrected ? this.aimPitch : this.pitch,
      buttons,
      weapon: this.wantWeapon,
      viewTick: this.cur.tick,
    };
  }

  /** Drain the mouse into yaw/pitch (sensitivity incl. the ADS blend and aim-assist friction). */
  private applyMouseLook(dt: number) {
    const [mdx, mdy] = this.input.consumeMouse();
    this.frameMouse = [this.frameMouse[0] + mdx, this.frameMouse[1] + mdy];
    const id = this.session.localId;
    const meNow = this.curById.get(id) ?? this.me(this.cur);
    const pad = this.input.pad;
    const padLook = this.input.enabled && pad.connected && dt > 0 && (pad.lookX !== 0 || pad.lookY !== 0);
    if (!this.input.enabled || meNow?.alive === false || meNow?.pending === true || (mdx === 0 && mdy === 0 && !padLook)) return;
    const d = this.settings.data;
    const w = meNow ? WEAPONS[meNow.weapon] : WEAPONS.vanta;
    // ADS from the two newest snapshots, interpolated (the sim ramps it per 60 Hz tick).
    const a1 = meNow?.ads ?? 0;
    const a0 = this.prevById.get(id)?.ads ?? a1;
    const ads = lerp(a0, a1, THREE.MathUtils.clamp((this.acc + dt) / TICK_DT, 0, 1));
    const zoomScale = 1 + (w.adsFovScale - 1) * ads;
    // Blend into ADS sensitivity with the zoom: a hard switch at 50% ADS made
    // the crosshair speed jump mid-transition.
    // Aim assist (opt-in): friction only, never pulls the view; eased in updateAssist.
    const sens = d.sensitivity * MOUSE_SCALE * lerp(1, d.adsSensitivity * Math.max(0.35, zoomScale), ads) * (1 - this.assistW);
    const p0 = this.pitch;
    let dYaw = -mdx * sens;
    let dPitch = -mdy * sens * d.sensitivityY * (d.invertY ? -1 : 1);
    if (padLook) {
      // Right stick: a turn rate (rad/s), scaled by the same ADS blend and aim-assist friction as the mouse.
      const rate = PAD_TURN_RATE * d.padSensitivity * lerp(1, d.padAdsSensitivity * Math.max(0.35, zoomScale), ads) * (1 - this.assistW) * dt;
      dYaw -= pad.lookX * rate;
      dPitch -= pad.lookY * rate * 0.75 * d.padSensitivityY * (d.padInvertY ? -1 : 1);
    }
    this.yaw += dYaw;
    this.pitch += dPitch;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.53, 1.53);
    // Mouse movement against the kick counts as countered recoil.
    this.recoilCompP = within(this.recoilCompP - (this.pitch - p0), this.viewRecoilP);
    this.recoilCompY = within(this.recoilCompY - dYaw, this.viewRecoilY);
  }

  /** DEADSHOT-style slide indicator: the bound key and arrows, dimmed while sliding or cooling down. */
  private readonly slideHint = h("div", { class: "slide-hint" }, h("span", { class: "sh-key" }), h("span", { class: "sh-arrows" }, "›››"));
  private slideWait = 0;
  private slideWas = false;
  private slideKey = "";
  private updateSlideHint(dt: number, me: PlayerSnapshot) {
    const key = bindingLabel(this.settings.data.bindings.sprint).replace(/^[LR]-/, "").toUpperCase();
    if (key !== this.slideKey) this.slideHint.firstElementChild!.textContent = `[${(this.slideKey = key)}] SLIDE`;
    // The cooldown runs from the end of a slide, on the ground (as in the sim).
    if (this.slideWas && !me.sliding) this.slideWait = MOVE.slideCooldown;
    this.slideWas = me.sliding;
    if (!me.sliding && me.grounded) this.slideWait = Math.max(0, this.slideWait - dt);
    toggleClass(this.slideHint, "off", me.sliding || this.slideWait > 0);
  }

  /** Movement tuning: horizontal speed and the best of the last 2 s, on screen (offline only). */
  private readonly speedo = h("div", { class: "speedo", style: "display:none" });
  private speedoPeak = { v: 0, at: 0 };
  private speedoText = "";
  private updateSpeedo(dt: number, me: PlayerSnapshot) {
    const show = MoveTuning.showSpeed && !MoveTuning.online;
    this.speedo.style.display = show ? "" : "none";
    if (!show) return;
    const v = Math.hypot(me.vel.x, me.vel.z);
    this.speedoPeak.at += dt;
    if (v >= this.speedoPeak.v || this.speedoPeak.at > 2) this.speedoPeak = { v, at: 0 };
    const text = `${v.toFixed(1)} m/s · peak ${this.speedoPeak.v.toFixed(1)} · ${me.grounded ? "ground" : "air"}${me.sliding ? " · slide" : ""}`;
    if (text !== this.speedoText) this.speedo.textContent = this.speedoText = text;
  }

  /** Clock time of the last "Headshot +50" notice (a shotgun volley shows one). */
  private lastHeadshotNotice = -1;

  /** Snapshot tick of the last scope-in click (one per ADS start). */
  private scopeClickTick = -1;

  /** Victim id -> clock time of the last predicted (client-side) hit marker, so the server's damage event does not double it. */
  private readonly predictedHit = new Map<string, number>();
  /** Online: show the hit marker at once from the predicted impact; the server's damage event confirms the numbers and kills. */
  private predictHitMarker(impacts: { playerId?: string | null; headshot?: boolean }[]) {
    const me = this.curById.get(this.session.localId);
    for (const imp of impacts) {
      if (!imp.playerId) continue;
      const v = this.curById.get(imp.playerId);
      if (!v || !v.alive || (isTeamMode(this.cur.mode) && me && v.color === me.color)) continue;
      this.hud.hit(imp.headshot ? "head" : "body");
      this.audio.hitMarker(!!imp.headshot);
      this.predictedHit.set(imp.playerId, this.clock);
      return; // one marker per shot, shotgun blasts included
    }
  }

  /**
   * Aim at the instant the trigger went down. Ticks run at 60 Hz, so a click used to fire along
   * the yaw at the next tick (up to 16.7 ms of flick later); the press handler applies the mouse
   * movement received so far and keeps that aim for the first tick that carries the click.
   */
  private fireAim: { yaw: number; pitch: number } | null = null;
  private latchFireAim() {
    if (!this.input.enabled || !this.started || this.paused) return;
    this.applyMouseLook(0);
    this.updateAimCorrection();
    this.fireAim = { yaw: this.aimCorrected ? this.aimYaw : this.yaw, pitch: this.aimCorrected ? this.aimPitch : this.pitch };
  }

  // ── Frame ──────────────────────────────────────────────────────────
  frame(dt: number) {
    this.fpsSmoothed = lerp(this.fpsSmoothed, 1 / Math.max(1e-4, dt), 0.05);
    this.frameTimes[this.frameTimeN++ % this.frameTimes.length] = dt * 1000;
    if (this.settings.data.showFps && this.clock - this.frameTimeAt > 0.5 && this.frameTimeN >= 30) this.refreshFrameStats();
    if (!this.lowResHinted && this.settings.data.dynamicResolution && this.settings.data.quality !== "low") {
      this.lowResTime = this.gfx.effectiveScale <= 0.62 ? this.lowResTime + dt : 0;
      if (this.lowResTime > 8) {
        this.lowResHinted = true;
        const lower = this.settings.data.quality === "high" ? "Balanced" : "Performance";
        this.hud.info(`Resolution reduced to hold 60 fps. For a sharper picture try the ${lower} preset (Settings › Video)`);
      }
    }
    this.guardFrameRate(dt);
    const meNow = this.curById.get(this.session.localId) ?? this.me(this.cur);

    // Mouse look every frame for minimum latency (and again at the instant of a click, see fireAim).
    this.applyMouseLook(dt);
    // Third person: re-point the shot at what the crosshair covers now, with this frame's mouse
    // aim (it used to be computed after the render, so the command carried last frame's aim).
    this.updateAimCorrection();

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
        this.syncPhase();
        this.syncPending();
        this.acc -= TICK_DT;
        n++;
      }
      if (n === MAX_TICKS_PER_FRAME) this.acc = 0;
    }
    const alpha = this.paused ? 1 : THREE.MathUtils.clamp(this.acc / TICK_DT, 0, 1);
    this.renderFrame(dt, alpha);
  }

  /** Colour each third-person body was built with (rebuilt when a player changes team). */
  private readonly avatarColor = new Map<string, number>();
  private slowTime = 0;
  private lastStepDown = -1e9;

  /**
   * Smoothness guard: when frames stay slower than 45 fps for 3 s of play and
   * dynamic resolution can't help (off, or already at its floor), drop one
   * graphics preset (or switch dynamic resolution on at Low) and say so.
   */
  private guardClock = 0;
  private guardFrameRate(dt: number) {
    if (!this.started || this.paused || document.hidden) return;
    // The first seconds of a match hitch while shaders and models settle: not a reason to lower the graphics for good.
    this.guardClock += dt;
    if (this.guardClock < 15) return;
    // One long hitch counts for at most 50 ms; it takes steady slowness (4 s of it) to step down.
    this.slowTime = dt > 1 / 45 ? this.slowTime + Math.min(dt, 0.05) : Math.max(0, this.slowTime - dt * 2);
    const d = this.settings.data;
    const atFloor = !d.dynamicResolution || this.gfx.effectiveScale <= 0.6;
    const now = performance.now();
    if (this.slowTime < 4 || !atFloor || now - this.lastStepDown < 6000) return;
    this.slowTime = 0;
    this.lastStepDown = now;
    const order: Quality[] = ["high", "medium", "low"];
    const next = order[order.indexOf(d.quality) + 1];
    if (next) {
      this.settings.update((s) => {
        s.quality = next;
        s.qualityAuto = false;
      });
      this.hud.info(`Graphics lowered to ${next === "medium" ? "Balanced" : "Performance"} to keep the game smooth (Settings › Video)`);
    } else if (!d.dynamicResolution) {
      this.settings.update((s) => (s.dynamicResolution = true));
      this.hud.info("Dynamic resolution switched on to keep the game smooth (Settings › Video)");
    }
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
    // Scope-in click as a scoped gun starts aiming.
    if (w.scoped && me.alive && me.ads > 0 && prevMe.ads === 0 && this.scopeClickTick !== this.cur.tick) {
      this.scopeClickTick = this.cur.tick;
      this.audio.scope();
    }

    // Springs.
    // Fixed substeps keep the spring stable at low frame rates.
    for (let n = Math.min(60, Math.max(1, Math.ceil(dt * 240))), i = 0, h = dt / n; i < n; i++) {
      this.landDipV += (-60 * this.landDip - 9 * this.landDipV) * h;
      this.landDip += this.landDipV * h;
    }

    // Camera.
    cam.rotation.order = "YXZ";
    const pending = me.pending === true;
    if (pending) {
      // Not in the match yet (team pick): a slow overview of the arena.
      this.recoilCompP = this.recoilCompY = 0;
      this.overviewCamera(dt);
    } else if (me.alive) {
      const eye = PLAYER.standEye + (PLAYER.crouchEye - PLAYER.standEye) * local.crouch;
      // Autostep lifts the feet up to 0.45 m in one tick; ease the view through it.
      const dy = local.pos.y - this.lastFeetY;
      if (me.grounded && dy > 0.08 && dy < 0.6) this.stepOffset = Math.max(-0.6, this.stepOffset - dy);
      this.lastFeetY = local.pos.y;
      this.stepOffset *= Math.exp(-dt * 14);
      // No camera shake (removed at the user's request): the view only moves with the mouse and recoil.
      cam.position.set(local.pos.x, local.pos.y + eye + this.landDip * 0.08 + this.stepOffset, local.pos.z);
      // Follow the newest simulated recoil (the value the next shot uses), not the
      // tick-interpolated one a tick behind it; the sim applies each kick within
      // one tick, and easing it over ~25 ms keeps full-auto from a 10 Hz judder.
      const vp0 = this.viewRecoilP,
        vy0 = this.viewRecoilY;
      const kr = 1 - Math.exp(-dt / 0.012);
      this.viewRecoilP += (me.recoilPitch - vp0) * kr;
      this.viewRecoilY += (me.recoilYaw - vy0) * kr;
      // Hand back the recoil the player countered as it recovers, so the view
      // settles where they pulled it instead of sinking below it. Held only
      // while an auto spray / burst is still running (the sim's sustain cap
      // relies on that recovery); it resumes the moment the trigger is released.
      // A fixed post-shot wait here lost most of the hand-back: pump/bolt guns
      // recover ~75% and the Vanta ~45% within the first ~0.2 s.
      const sinceShot = this.clock - this.lastShotAt;
      const streaming =
        (me.fireMode === "auto" && this.input.enabled && this.input.isDown("fire") && sinceShot < w.fireInterval * 1.5 + 0.03) ||
        (me.fireMode === "burst" && sinceShot < w.burst.interval * 1.5 + 0.03);
      if (!streaming) {
        const tp = recovered(vp0, this.viewRecoilP, this.recoilCompP);
        const ty = recovered(vy0, this.viewRecoilY, this.recoilCompY);
        this.pitch = THREE.MathUtils.clamp(this.pitch + tp, -1.53, 1.53);
        this.yaw += ty;
        this.recoilCompP -= tp;
        this.recoilCompY -= ty;
      }
      this.recoilCompP = within(this.recoilCompP, this.viewRecoilP);
      this.recoilCompY = within(this.recoilCompY, this.viewRecoilY);
      cam.rotation.set(this.pitch + this.viewRecoilP, this.yaw + this.viewRecoilY, 0);
      this.deathTime = 0;
      this.spectated = null;
      this.thirdPersonCamera(dt, ads, w.scoped);
    } else {
      // Down: watch through the killer's eyes (their aim, their gun) until you respawn.
      this.recoilCompP = this.recoilCompY = 0;
      this.deathTime += dt;
      const killer = this.killerId ? this.interpPlayer(this.killerId, alpha) : null;
      if (killer && killer.p.alive && killer.p.id !== me.id && !killer.p.pending) {
        const eye = PLAYER.standEye + (PLAYER.crouchEye - PLAYER.standEye) * killer.crouch;
        tmpV.set(killer.pos.x, killer.pos.y + eye, killer.pos.z);
        const k = 1 - Math.exp(-9 * dt);
        if (this.spectated !== killer.p.id) cam.position.set(local.pos.x, local.pos.y + 1.4, local.pos.z);
        cam.position.lerp(tmpV, this.spectated === killer.p.id ? Math.max(k, 0.6) : k);
        tmpQ.setFromEuler(tmpEuler.set(killer.pitch + killer.p.recoilPitch, killer.yaw + killer.p.recoilYaw, 0));
        if (this.spectated !== killer.p.id) cam.quaternion.copy(tmpQ);
        else cam.quaternion.slerp(tmpQ, 1 - Math.exp(-14 * dt));
        this.spectated = killer.p.id;
      } else {
        // Nobody to watch (self kill, killer gone): rise above the body and look down.
        this.spectated = null;
        const rise = Math.min(1, this.deathTime / 1.2);
        cam.position.set(local.pos.x, local.pos.y + 1.4 + rise * 2.2, local.pos.z);
        cam.rotation.x = lerp(cam.rotation.x, -0.6, 1 - Math.exp(-2 * dt));
      }
    }
    const baseV = verticalFov(d.fov);
    const sprintKick = me.sprinting ? 4 : me.sliding ? 7 : 0;
    const fovTarget = baseV * (1 + (w.adsFovScale - 1) * adsEase) + sprintKick * (1 - adsEase);
    this.fovCurrent = lerp(this.fovCurrent, fovTarget, 1 - Math.exp(-18 * dt));
    if (!pending && Math.abs(cam.fov - this.fovCurrent) > 0.01) {
      cam.fov = this.fovCurrent;
      cam.updateProjectionMatrix();
    }

    // Avatars.
    this.updateSelfAvatar(me, local.pos, dt, pending);
    for (const p of this.cur.players) {
      // Pending players (picking a team) are parked out of the match: no body.
      if (p.id === this.session.localId || p.pending) continue;
      let av = this.avatars.get(p.id);
      // Team switch (lobby, mode change): a body is built with its colour, so rebuild it
      // once the alive, interpolated sample carries the new one. Rare, so the rebuild is fine.
      if (av && p.alive && this.avatarColor.get(p.id) !== p.color) {
        av.dispose();
        this.avatars.delete(p.id);
        av = undefined;
      }
      if (!av) {
        // Built once with its colour: wait until they're alive at the render tick. A
        // remote's pending flag is the newest frame's, its colour/alive the interpolated
        // one, so right after Deploy the sample is still parked and PENDING_COLOR grey.
        if (!p.alive) continue;
        av = createCombatant(p.id, p.color);
        this.avatars.set(p.id, av);
        this.avatarColor.set(p.id, p.color);
        this.gfx.scene.add(av.root);
      }
      const ip = this.interpPlayer(p.id, alpha)!;
      // Team modes: teammates glow in your team colour, enemies get a faint rim in theirs.
      if (av.setHighlight) {
        const team = isTeamMode(this.cur.mode) && !me.pending;
        av.setHighlight(p.color, !team ? 0 : p.color === me.color ? 0.55 : 0.18);
      }
      av.update(p, ip.pos, ip.yaw, ip.pitch, dt);
    }
    // The killer's body is out of the way of their own view.
    if (this.hiddenAvatar && this.hiddenAvatar !== this.spectated) {
      const prev = this.avatars.get(this.hiddenAvatar);
      if (prev) prev.root.visible = true;
      this.hiddenAvatar = null;
    }
    if (this.spectated) {
      const av = this.avatars.get(this.spectated);
      if (av) {
        av.root.visible = false;
        this.hiddenAvatar = this.spectated;
      }
    }
    for (const [id, av] of this.avatars) {
      const p = this.curById.get(id);
      if (!p || p.pending) {
        av.dispose();
        this.avatars.delete(id);
        this.avatarColor.delete(id);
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
      if (!p.alive || p.pending || !p.grounded || p.sliding || p.crouch > 0.5 || moved > 2) continue;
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
    // Whose hands the viewmodel shows: yours, or the killer's while you watch them.
    const watched = this.spectated ? (this.curById.get(this.spectated) ?? null) : null;
    const src = watched ?? me;
    const srcYaw = watched ? watched.yaw : this.yaw;
    vm.update(
      dt,
      {
        weapon: src.weapon,
        ads: watched ? watched.ads : ads,
        sprinting: src.sprinting,
        sliding: src.sliding,
        speed: Math.hypot(src.vel.x, src.vel.z),
        // Sideways speed in the view's right direction (view right = (cos yaw, 0, -sin yaw)).
        strafe: THREE.MathUtils.clamp((src.vel.x * Math.cos(srcYaw) - src.vel.z * Math.sin(srcYaw)) / MOVE.walkSpeed, -1, 1),
        grounded: src.grounded,
        reload: src.reload,
        draw: src.draw,
        alive: watched ? true : me.alive,
        ammo: src.ammo,
      },
      this.frameMouse[0],
      this.frameMouse[1],
      d.viewBob,
    );
    this.frameMouse[0] = this.frameMouse[1] = 0;

    this.gfx.effects.update(dt);
    cam.updateMatrixWorld();
    this.dmgNums.update(dt, cam, window.innerWidth, window.innerHeight);

    // Audio listener.
    cam.getWorldDirection(tmpV);
    this.audio.setListener(cam.position, tmpV);

    this.gfx.setLowHealth(me.alive && !pending && me.health < 35 ? 1 - me.health / 35 : 0);

    // HUD.
    // Newest sim spread (the cone the next round uses), eased ~35 ms so bloom
    // opens and closes smoothly instead of jumping a step per shot / tick.
    this.spreadView += (me.spread - this.spreadView) * (1 - Math.exp(-dt / 0.035));
    this.crosshairKick *= Math.exp(-dt * (this.crosshairKick > 1.5 ? 5 : 16));
    const spreadPx = (Math.tan(this.spreadView) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) * (window.innerHeight / 2) + this.crosshairKick * 4;
    const scoped = w.scoped ? THREE.MathUtils.clamp((ads - 0.85) / 0.15, 0, 1) : 0;
    this.hud.update(
      {
        me,
        snap: this.cur,
        spreadPx,
        fps: this.fpsSmoothed,
        perf: { scale: this.gfx.effectiveScale, gpuMs: this.gfx.gpuMs, frameAvg: this.frameStats.avg, frameP95: this.frameStats.p95 },
        net: this.session.netStats?.() ?? null,
        target: me.alive && !pending ? this.findTarget(alpha) : null,
        scoped,
        ads: me.alive && !pending && !this.gfx.thirdPerson ? ads : 0,
        crosshairVisible: me.alive && !pending && (this.gfx.thirdPerson || ads < 0.5) && !me.sprinting,
        view: { x: cam.position.x, z: cam.position.z, yaw: this.yaw },
      },
      dt,
    );
    this.plates.update(dt, cam, this.cur, me, window.innerWidth, window.innerHeight, scoped);
    this.objectiveView.update(dt, this.cur.objectives);
    this.markers.update(cam, this.cur, me, window.innerWidth, window.innerHeight);
    this.updateHitboxViz(alpha);
    this.updateAssist(dt, me, alpha);
    this.updateSpeedo(dt, me);
    this.updateSlideHint(dt, me);
    if (d.minimap && !pending) {
      let n = 0;
      for (const p of this.cur.players) {
        if (p.id === me.id || p.pending || !p.alive) continue;
        const ip = this.interpPlayer(p.id, alpha);
        if (!ip) continue;
        const r = (this.radar[n++] ??= { p, x: 0, z: 0, yaw: 0 });
        r.p = p;
        r.x = ip.pos.x;
        r.z = ip.pos.z;
        r.yaw = ip.yaw;
      }
      this.radar.length = n;
      this.minimap.update(dt, { p: me, x: cam.position.x, z: cam.position.z, yaw: this.yaw }, this.radar, isTeamMode(this.cur.mode), d.minimapRotate);
    }
    this.scoreboard.update(this.input.enabled && this.input.isDown("scoreboard"), this.cur, this.session.localId);
    if (this.resultsShown && this.overlay) {
      const cd = this.overlay.querySelector<HTMLElement>("[data-countdown]");
      if (cd) cd.textContent = String(Math.max(0, Math.ceil(this.cur.nextMatchIn ?? 0)));
    }
    if (!me.alive && !pending) this.death.update(me.respawnIn);
    if (this.pendingSeen && this.teamPick && this.overlay === this.teamPick.el) this.teamPick.update(this.cur);
    const waiting = this.cur.phase === "waiting";
    if (waiting && this.lobby && this.overlay === this.lobby.el) this.lobby.update(this.cur);
    toggleClass(this.lobbyBanner, "hidden", !waiting || this.overlay !== null);
  }

  /**
   * Over-the-shoulder camera: from the first-person eye pose already set on the camera,
   * back off 2.6 m (1.4 m aiming) and 0.55 m right, pulled in front of walls. Scoped
   * aiming blends back into first person for the scope. The shot still starts at the
   * eye, so the aim sent to the sim is re-pointed from the eye at whatever the
   * crosshair ray covers (no parallax miss at short range, no double recoil).
   */
  /**
   * The third-person shoulder point beside and above the eye, stopped short of any wall or ceiling on the
   * way there (it used to be taken as free, so next to a wall the camera started on the far side of it).
   */
  private shoulderPivot(eye: THREE.Vector3, right: THREE.Vector3, tp: number, out: THREE.Vector3) {
    const off = out.copy(right).multiplyScalar(TP_RIGHT * tp);
    off.y += TP_UP * tp;
    const len = off.length();
    if (len < 1e-4) return out.copy(eye);
    off.divideScalar(len);
    const hit = this.session.physics.castRay({ x: eye.x, y: eye.y, z: eye.z }, { x: off.x, y: off.y, z: off.z }, len + CAMERA_GAP);
    const d = hit ? Math.max(0, hit.toi - CAMERA_GAP) : len;
    return out.multiplyScalar(d).add(eye);
  }

  /** How far back from the pivot the camera may sit: checked with a small bundle of rays, not one line. */
  private cameraRoom(pivot: THREE.Vector3, back: THREE.Vector3) {
    let room = TP_BACK;
    for (const [dx, dy, dz] of CAMERA_PROBES) {
      const o = { x: pivot.x + dx, y: pivot.y + dy, z: pivot.z + dz };
      const hit = this.session.physics.castRay(o, { x: back.x, y: back.y, z: back.z }, TP_BACK + CAMERA_GAP);
      // A probe starting inside geometry (toi ~0) is ignored: the pivot itself is clear.
      if (hit && hit.toi > 0.02) room = Math.min(room, Math.max(0, hit.toi - CAMERA_GAP));
    }
    return room;
  }

  private thirdPersonCamera(dt: number, ads: number, scoped: boolean) {
    const cam = this.gfx.camera;
    // Aiming down sights (any gun) goes to first person: the sight / scope lines up exactly
    // with the shot, and the over-the-shoulder view never shows a half-way camera.
    void scoped;
    const want = this.settings.data.thirdPerson && ads < 0.25 ? 1 : 0;
    this.tpBlend += (want - this.tpBlend) * (1 - Math.exp(-dt * 22));
    if (this.tpBlend < 0.01 && want === 0) this.tpBlend = 0;
    const tp = this.tpBlend;
    this.gfx.thirdPerson = tp > 0.5;
    if (tp <= 0) return;
    const eye = tmpV.copy(cam.position);
    // Camera axes from mouse aim + view recoil (what the player sees).
    const q = cam.quaternion;
    const fwd = tmpV2.set(0, 0, -1).applyQuaternion(q);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const pivot = this.shoulderPivot(eye, right, tp, new THREE.Vector3());
    const back = new THREE.Vector3().copy(fwd).negate();
    const target = this.cameraRoom(pivot, back) * tp;
    // Pull in at once (no clipping), ease back out.
    this.tpDist = target < this.tpDist ? target : this.tpDist + (target - this.tpDist) * (1 - Math.exp(-dt * 6));
    cam.position.copy(pivot).addScaledVector(back, this.tpDist);
  }

  private readonly _aimEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly _aimQ = new THREE.Quaternion();
  private readonly _aimDir = new THREE.Vector3();
  private readonly _aimOrigin = new THREE.Vector3();
  private readonly _aimEye = new THREE.Vector3();
  private readonly _aimRight = new THREE.Vector3();
  private readonly _aimT = new THREE.Vector3();
  private readonly _aimO = { x: 0, y: 0, z: 0 };
  private readonly _aimD = { x: 0, y: 0, z: 0 };
  private readonly _aimPose = { x: 0, y: 0, z: 0, crouch: 0, alive: true, vx: 0, vz: 0, slide: 0 };

  /**
   * Third person: where does the crosshair ray (mouse aim, no recoil) hit, seen from the camera as
   * it is placed for the CURRENT mouse aim? The shot starts at the eye, so it is re-pointed at that
   * point. Computed before every tick (and at the click), never after the render.
   */
  private updateAimCorrection() {
    this.aimCorrected = false;
    const tp = this.tpBlend;
    if (tp <= 0.01) return;
    const me = this.curById.get(this.session.localId) ?? this.me(this.cur);
    if (!me || !me.alive || me.pending) return;
    const eyeY = me.pos.y + PLAYER.standEye + (PLAYER.crouchEye - PLAYER.standEye) * me.crouch;
    // Camera as thirdPersonCamera places it: pivot at the shoulder, back along the view.
    const q = this._aimQ.setFromEuler(this._aimEuler.set(this.pitch + this.viewRecoilP, this.yaw + this.viewRecoilY, 0));
    const fwd = tmpV2.set(0, 0, -1).applyQuaternion(q);
    const right = this._aimRight.set(1, 0, 0).applyQuaternion(q);
    const origin = this.shoulderPivot(this._aimEye.set(me.pos.x, eyeY, me.pos.z), right, tp, this._aimOrigin);
    origin.addScaledVector(fwd, -this.tpDist);
    const aimDir = this._aimDir.set(0, 0, -1).applyEuler(this._aimEuler.set(this.pitch, this.yaw, 0));
    const o = this._aimO;
    o.x = origin.x;
    o.y = origin.y;
    o.z = origin.z;
    const dirv = this._aimD;
    dirv.x = aimDir.x;
    dirv.y = aimDir.y;
    dirv.z = aimDir.z;
    const mapHit = this.session.physics.castRay(o, dirv, 250);
    let best = mapHit ? mapHit.toi : 250;
    const pose = this._aimPose;
    for (const p of this.cur.players) {
      if (p.id === this.session.localId || !p.alive || p.pending) continue;
      pose.x = p.pos.x;
      pose.y = p.pos.y;
      pose.z = p.pos.z;
      pose.crouch = p.crouch;
      pose.vx = p.vel.x;
      pose.vz = p.vel.z;
      pose.slide = p.sliding ? 1 : 0;
      const r = hitTestPose(pose, o, dirv, best);
      if (r && r.t < best) best = r.t;
    }
    const T = this._aimT.set(o.x, o.y, o.z).addScaledVector(aimDir, best);
    const dx = T.x - me.pos.x,
      dy = T.y - eyeY,
      dz = T.z - me.pos.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz > 0.8) {
      this.aimYaw = Math.atan2(-dx, -dz);
      this.aimPitch = THREE.MathUtils.clamp(Math.atan2(dy, horiz), -1.53, 1.53);
      // Never swing the aim far from the mouse (e.g. the ray grazing a nearby edge).
      const dyaw = Math.atan2(Math.sin(this.aimYaw - this.yaw), Math.cos(this.aimYaw - this.yaw));
      if (Math.abs(dyaw) < 0.35 && Math.abs(this.aimPitch - this.pitch) < 0.35) this.aimCorrected = true;
    }
  }

  /** Your own operator, drawn in third person (built lazily, rebuilt on a team colour change). */
  private updateSelfAvatar(me: PlayerSnapshot, pos: THREE.Vector3, dt: number, pending: boolean) {
    // Hidden once the camera is near the eye (it would sit inside the body and show a floating gun).
    const show = this.tpBlend > 0.6 && me.alive && !pending;
    if (this.selfAvatar && (me.color !== this.selfAvatarColor || !show)) {
      if (me.color !== this.selfAvatarColor || !me.alive) {
        this.selfAvatar.dispose();
        this.selfAvatar = null;
      } else this.selfAvatar.root.visible = false;
    }
    if (!show) return;
    if (!this.selfAvatar) {
      this.selfAvatar = createCombatant(`${me.id}-self`, me.color);
      this.selfAvatarColor = me.color;
      this.gfx.scene.add(this.selfAvatar.root);
    }
    this.selfAvatar.root.visible = true;
    this.selfAvatar.update(me, pos, this.yaw, this.pitch, dt);
  }

  private refreshFrameStats() {
    this.frameTimeAt = this.clock;
    const n = Math.min(this.frameTimeN, this.frameTimes.length);
    const s = Array.from(this.frameTimes.subarray(0, n)).sort((a, b) => a - b);
    this.frameStats.avg = s.reduce((a, b) => a + b, 0) / n;
    this.frameStats.p95 = s[Math.min(n - 1, Math.floor(n * 0.95))];
  }

  /** Aim-assist friction now applied to mouse look (0 = none). */
  private assistW = 0;

  /**
   * Opt-in aim assist: while the crosshair is over (or just beside) a visible
   * enemy's body, mouse look slows by up to 22 % (Low) / 38 % (Medium). It only
   * damps your own input, so it never moves the view by itself.
   */
  private updateAssist(dt: number, me: PlayerSnapshot, alpha: number) {
    const lvl = this.settings.data.aimAssist;
    let want = 0;
    if (lvl > 0 && me.alive && !me.pending && !me.sprinting) {
      const cam = this.gfx.camera;
      cam.getWorldDirection(tmpV);
      let best = 0;
      let bestDist = 0;
      let bestDir: { x: number; y: number; z: number } | null = null;
      for (const p of this.cur.players) {
        if (p.id === me.id || !p.alive || p.pending) continue;
        if (isTeamMode(this.cur.mode) && p.color === me.color) continue;
        const ip = this.interpPlayer(p.id, alpha);
        if (!ip) continue;
        const dx = ip.pos.x - cam.position.x;
        const dy = ip.pos.y + lerp(1.15, 0.75, ip.crouch) - cam.position.y;
        const dz = ip.pos.z - cam.position.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 1 || dist > 70) continue;
        const cos = (dx * tmpV.x + dy * tmpV.y + dz * tmpV.z) / dist;
        const ang = Math.acos(Math.min(1, cos));
        // Body half-width plus a little margin, as an angle at this range.
        const radius = Math.atan(0.6 / dist);
        if (ang >= radius) continue;
        const k = 1 - ang / radius;
        if (k > best) {
          best = k;
          bestDist = dist;
          bestDir = { x: dx / dist, y: dy / dist, z: dz / dist };
        }
      }
      if (bestDir) {
        const hit = this.session.physics.castRay({ x: cam.position.x, y: cam.position.y, z: cam.position.z }, bestDir, bestDist);
        if (!hit || hit.toi > bestDist - 0.6) want = Math.min(1, best * 1.6) * (lvl >= 2 ? 0.38 : 0.22);
      }
    }
    // Quick in, slower out, so the slowdown never snaps.
    this.assistW += (want - this.assistW) * (1 - Math.exp(-dt * (want > this.assistW ? 30 : 12)));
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
    const me = this.curById.get(this.session.localId);
    for (const p of this.cur.players) {
      if (p.id === this.session.localId || !p.alive) continue;
      // Teammates have nameplates; the crosshair tag is for enemies.
      if (me && isTeamMode(this.cur.mode) && p.color === me.color) continue;
      const ip = this.interpPlayer(p.id, alpha)!;
      const r = hitTestPose({ x: ip.pos.x, y: ip.pos.y, z: ip.pos.z, crouch: ip.crouch, alive: true, vx: p.vel.x, vz: p.vel.z, slide: p.sliding ? 1 : 0 }, o, dir, best);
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
          if (local && this.gfx.thirdPerson && this.selfAvatar) {
            this.lastShotAt = this.clock;
            this.gfx.viewmodel?.onShot();
            this.selfAvatar.onShot();
            from.copy(this.selfAvatar.muzzleWorld);
            this.audio.shot(e.weapon, null, (find(lid)?.ads ?? 0) > 0.5);
            if (e.weapon === "lance") this.audio.pump(e.weapon);
            fx.muzzleFlash(from, e.weapon === "breaker" ? 1.4 : 1, true);
            fx.muzzleSmoke(from, tmpV2, e.weapon === "breaker" ? 2 : 0.6);
            // The double-barrel holds its hulls until it is broken open to reload.
            if (e.weapon !== "breaker") this.queueShell(from, e.weapon, e.weapon === "lance" ? 0.45 : 0, false);
          } else if (local) {
            this.lastShotAt = this.clock;
            const vm = this.gfx.viewmodel!;
            vm.onShot();
            vm.muzzleViewSpace(from).applyMatrix4(cam.matrixWorld);
            this.audio.shot(e.weapon, null, (find(lid)?.ads ?? 0) > 0.5);
            if (e.weapon === "lance") this.audio.pump(e.weapon);
            fx.muzzleFlash(from, 0.01, true);
            fx.muzzleSmoke(from, tmpV2, e.weapon === "breaker" ? 2 : e.weapon === "lance" ? 1.4 : 0.5);
            // Brass leaves the port to the right (pump/bolt guns eject when cycled).
            const port = vm.ejectViewSpace(new THREE.Vector3()).applyMatrix4(cam.matrixWorld);
            if (e.weapon !== "breaker") this.queueShell(port, e.weapon, e.weapon === "lance" ? 0.45 : 0, true);
          } else {
            const av = this.avatars.get(e.shooter);
            av?.onShot();
            this.minimap.ping(e.shooter);
            if (av) from.copy(av.muzzleWorld);
            else from.set(e.origin.x, e.origin.y - 0.2, e.origin.z);
            fx.muzzleFlash(from, e.weapon === "breaker" ? 1.4 : 1, true);
            this.audio.shot(e.weapon, e.origin);
            if (av && from.distanceToSquared(cam.position) < 30 * 30) {
              tmpV.set(e.origin.x - from.x, 0, e.origin.z - from.z).normalize().negate();
              fx.muzzleSmoke(from, tmpV, e.weapon === "breaker" ? 1.5 : 0.4);
              this.queueShell(from, e.weapon, 0, false);
            }
            this.audio.flyby(e.origin, e.impacts, cam.position);
          }
          const pellets = e.impacts.length;
          // Bullet trails (setting, on by default): every player's rounds, your own included;
          // a trail every other round on rapid-fire guns, two per shotgun blast.
          let tracerMask = 0;
          if (this.settings.data.tracers) {
            const nShot = (this.shotCount.get(e.shooter) ?? 0) + 1;
            this.shotCount.set(e.shooter, nShot);
            const rapid = e.weapon === "vanta";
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
            if (imp.playerId) {
              fx.impact(to, n, "flesh", imp.headshot ? 2 : heavy);
              // Your own hits already thud through the hit marker.
              if (!local && (i === 0 || pellets <= 3)) this.audio.impact("flesh", imp.point, cam.position);
            } else {
              const kind = surfaceOf(this.session.physics.materialAt({ x: to.x + n.x * 0.05, y: to.y + n.y * 0.05, z: to.z + n.z * 0.05 }, { x: -n.x, y: -n.y, z: -n.z }, 0.2));
              fx.impact(to, n, kind, heavy);
              if (i === 0 || pellets <= 3) this.audio.impact(kind, imp.point, cam.position);
            }
          });
          // DEADSHOT's crosshair opens wide for a moment after a shotgun blast (about +3% of the screen height).
          if (local) this.crosshairKick = e.impacts.length > 3 ? 7 : 1;
          if (local && this.session.online) this.predictHitMarker(e.impacts);
          break;
        }
        case "damage":
          if (e.attacker === lid && e.victim !== lid && e.headshot && this.clock - this.lastHeadshotNotice > 0.35) {
            // Headshot bonus (career XP), once per volley.
            this.lastHeadshotNotice = this.clock;
            this.hud.notice("Headshot", `+${HEADSHOT_XP}`);
          }
          if (e.attacker === lid && e.victim !== lid) {
            // Online the marker already fired from the predicted impact (predictHitMarker).
            const predictedAt = this.predictedHit.get(e.victim);
            if (predictedAt === undefined || this.clock - predictedAt > 0.8) {
              this.hud.hit(e.headshot ? "head" : "body");
              this.audio.hitMarker(e.headshot);
            }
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
          // Visible hit reaction on the body that was hit (your own operator too, in third person).
          (e.victim === lid ? this.selfAvatar : this.avatars.get(e.victim))?.onHit?.(e.from.x, e.from.z, e.amount, e.headshot, e.health <= 0);
          if (e.victim === lid) {
            this.hud.damageFrom(e.from.x, e.from.z, e.amount);
            this.audio.hurt(e.amount);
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
            this.audio.kill(e.streak, e.headshot);
            const meNow = find(lid);
            const dist = victim && meNow ? Math.hypot(victim.pos.x - meNow.pos.x, victim.pos.y - meNow.pos.y, victim.pos.z - meNow.pos.z) : 0;
            const s = STREAKS[e.streak];
            this.hud.eliminated(victim?.name ?? "", victim?.color ?? 0xffffff, e.headshot, e.weapon, dist, s ? `${s} · ${e.streak} kill streak` : undefined);
          }
          if (e.victim === lid) {
            this.killerId = e.killer;
            const meNow = find(lid);
            const dist = killer && meNow ? Math.hypot(killer.pos.x - meNow.pos.x, killer.pos.y - meNow.pos.y, killer.pos.z - meNow.pos.z) : 0;
            this.death.show(killer, e.weapon, e.headshot, e.killer === lid, dist, meNow?.weapon);
            this.audio.cancelReload();
            this.audio.death();
            this.adsToggled = false;
          }
          break;
        }
        case "assist":
          if (e.player === lid) this.hud.notice("Assist", "+50");
          break;
        case "objective": {
          const mine = e.player === lid;
          const who = find(e.player)?.name ?? "";
          const me = find(lid);
          const ours = me ? teamIndex(me.color) === e.team : false;
          if (e.action === "confirm") {
            if (mine) {
              this.hud.notice("Kill confirmed", this.cur.mode === "kc" ? "+20" : "+20 points");
              this.audio.kill(1, false);
            } else if (e.team >= 0) this.hud.notice(ours ? "Kill confirmed" : "Enemy confirmed a kill", teamName(e.team));
          } else if (e.action === "deny") {
            if (mine) this.hud.notice("Kill denied", "+10 points");
            else if (ours) this.hud.notice("Kill denied", teamName(e.team));
          } else if (e.action === "capture") this.hud.notice(ours ? "Point captured" : "Enemy captured a point", teamName(e.team));
          else if (e.action === "taken") this.hud.notice(mine ? "You have the flag" : ours ? "Your team took the flag" : "Your flag was taken", who);
          else if (e.action === "dropped") this.hud.notice(ours ? "Enemy flag dropped" : "Your flag was dropped");
          else if (e.action === "returned") this.hud.notice(ours ? "Your flag is back" : "Enemy flag returned");
          else if (e.action === "captured") {
            this.hud.notice(mine ? "You captured the flag" : ours ? "Flag captured" : "Enemy captured your flag", `${teamName(e.team)} +1`, true);
            if (ours) this.audio.kill(2, false);
          }
          break;
        }
        case "spawn":
          if (e.player === lid) {
            this.yaw = e.yaw;
            this.pitch = 0;
            this.viewRecoilP = this.viewRecoilY = 0;
            this.recoilCompP = this.recoilCompY = 0;
            this.killerId = null;
            this.adsToggled = this.crouchToggled = this.sprintToggled = false;
            this.death.hide();
            this.audio.spawn();
          }
          this.lastPos.delete(e.player);
          break;
        case "reload":
          // Shell-fed guns pass the planned shell count; inserts stop on "reloadend".
          if (e.player === lid) this.audio.reload(e.weapon, WEAPONS[e.weapon].reloadTime, e.shells);
          else {
            const p = find(e.player);
            if (p?.alive) this.audio.remoteReload(p.pos);
          }
          break;
        case "reloadend":
          if (e.player === lid) this.audio.reloadEnd(e.interrupted);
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
    recordMatch(this.cur, this.session.localId);
    this.resultsTimer = setTimeout(() => {
      // Still picking a team: the team pick shows the intermission countdown instead.
      if (!this.ended || this.pendingSeen) return;
      this.showResults();
    }, 2200);
  }

  /** Results screen of the match that just ended (online: counts down to the next round). */
  private showResults() {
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
        // Only lobby rooms carry `lobby` (the server sets hostId in quick-play rooms too).
        lobby: this.cur.lobby !== undefined,
      }),
    );
  }

  /** Online: the server started the next round after intermission. */
  private nextMatch() {
    this.ended = false;
    this.resultsShown = false;
    clearTimeout(this.resultsTimer);
    this.hud.reset();
    this.minimap.reset();
    this.death.hide();
    this.gfx.showViewmodel = true;
    if (this.pendingSeen) {
      // Still picking a team: stay on the team pick (it shows the fresh scores).
      this.gfx.showViewmodel = false;
      if (!this.teamPick || this.overlay !== this.teamPick.el) this.showTeamPick();
      return;
    }
    this.hud.notice("New match", `First to ${this.cur.killLimit}`, true);
    if (!this.input.engaged) this.showOverlay(clickToPlay("Click to deploy", this.subtitle(), () => this.engage()));
    else this.hideOverlay();
  }

  /** Tear down everything this match created. */
  dispose() {
    clearTimeout(this.resultsTimer);
    this.lobby?.dispose();
    this.lobby = null;
    this.teamPick?.dispose();
    this.teamPick = null;
    this.session.onConnection = undefined;
    for (const u of this.unsub) u();
    this.input.enabled = false;
    this.input.exitLock();
    for (const av of this.avatars.values()) av.dispose();
    this.selfAvatar?.dispose();
    this.selfAvatar = null;
    this.gfx.thirdPerson = false;
    this.avatars.clear();
    this.plates.dispose();
    this.markers.dispose();
    this.objectiveView.dispose();
    this.gfx.effects.clear();
    this.gfx.showViewmodel = false;
    this.root.remove();
    this.session.dispose();
  }
}

