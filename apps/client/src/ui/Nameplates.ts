import * as THREE from "three";
import { PLAYER, teamIndex, type PlayerSnapshot, type Vec3, type WorldSnapshot, isTeamMode } from "@halogen/shared";
import { h } from "./dom";

/** Interpolated render pose of a remote player (ClientGame's per-frame interp cache). */
export type PoseLookup = (id: string) => { pos: THREE.Vector3; crouch: number } | undefined;

interface LineTest {
  lineClear(a: Vec3, b: Vec3): boolean;
}

interface Plate {
  id: string;
  el: HTMLElement;
  info: HTMLElement;
  name: HTMLElement;
  bar: HTMLElement;
  chev: HTMLElement;
  color: number;
  shownName: string;
  shownHealth: number;
  low: boolean;
  /** Seconds until the next line-of-sight probe (staggered per plate). */
  losIn: number;
  los: boolean;
  /** Counted as a visible player last frame. */
  mate: boolean;
  /** An opponent: name and health only while in line of sight, no marker through walls. */
  foe: boolean;
  /** Eased 0..1: 0 = chevron marker, 1 = full name + bar. */
  full: number;
  /** Eased overall opacity (fades in/out on spawn, death, mode changes). */
  alpha: number;
  seen: number;
  // Last written style values (skip identical writes).
  wTf: string;
  wOp: string;
  wInfo: string;
  wChev: string;
}

/** Teammates: name + bar within this range when in line of sight; chevron only beyond / behind walls. */
const FULL_RANGE = 40;
/** Opponents: name + bar in line of sight within this range, nothing otherwise. */
const FOE_RANGE = 70;
/** Opponent plates are drawn in this colour (teammates keep their team colour). */
const FOE_COLOR = 0xff5560;
/** Line-of-sight probe interval per teammate (~7 Hz). */
const LOS_EVERY = 0.14;
/** Above the head top (m). */
const HEAD_CLEAR = 0.32;
/** Plates fade out inside this radius (px) around the crosshair. */
const CROSS_R = 60;

const _p = new THREE.Vector3();
const _eye: Vec3 = { x: 0, y: 0, z: 0 };
const _head: Vec3 = { x: 0, y: 0, z: 0 };

const hexColor = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

/**
 * Nameplates: callsign + health bar above every living player's head while in line of sight.
 * Teammates (team modes) show within ~40 m and keep a small team-coloured chevron through walls
 * and at range; opponents (and everyone in free-for-all) show in red within ~70 m and never
 * through walls.
 *
 * Cost: one absolutely positioned element per teammate, moved with
 * transform/opacity only; text and bar width are written only when they change.
 * Line of sight is probed against the map at ~7 Hz per teammate, staggered.
 */
export class Nameplates {
  readonly el: HTMLElement;
  private readonly plates = new Map<string, Plate>();
  private stagger = 0;
  private frame = 0;

  constructor(
    private readonly physics: LineTest,
    private readonly pose: PoseLookup,
  ) {
    this.el = h("div", { class: "nameplates" });
  }

  update(dt: number, camera: THREE.PerspectiveCamera, snap: WorldSnapshot, me: PlayerSnapshot, width: number, height: number, scoped: number) {
    this.frame++;
    const myTeam = isTeamMode(snap.mode) ? teamIndex(me.color) : -1;
    const globalHide = me.pending === true || snap.phase === "ended" || scoped > 0.05;
    const cx = width * 0.5;
    const cy = height * 0.5;
    _eye.x = camera.position.x;
    _eye.y = camera.position.y;
    _eye.z = camera.position.z;
    const kFull = 1 - Math.exp(-dt * 10);
    const kAlpha = 1 - Math.exp(-dt * 12);

    for (const p of snap.players) {
      if (p.id === me.id) continue;
      const shown = !globalHide && p.alive && !p.pending;
      const team = shown && myTeam >= 0 && teamIndex(p.color) === myTeam;
      let pl = this.plates.get(p.id);
      if (!shown && !pl) continue;
      if (!pl) pl = this.create(p);
      pl.seen = this.frame;
      // Keep tracking the head while a plate fades out (death, scope, mode change)
      // so it never hangs frozen in screen space while the view turns.
      const ip = shown || pl.alpha > 0 ? this.pose(p.id) : undefined;
      if (!shown && pl.mate) {
        // No stale line of sight carried over a death/respawn or scope: probe at
        // once when they count again, with a fresh offset so probes stay staggered.
        pl.los = false;
        pl.losIn = -(this.stagger++ % 7) * (LOS_EVERY / 7) - 1e-6;
      }
      pl.mate = shown;
      if (shown && pl.foe === team) {
        pl.foe = !team;
        pl.el.classList.toggle("foe", pl.foe);
      }
      let targetAlpha = 0;
      let targetFull = pl.full;
      let tf = pl.wTf;

      if (ip) {
        const crouchH = PLAYER.standHeight + (PLAYER.crouchHeight - PLAYER.standHeight) * ip.crouch;
        _p.set(ip.pos.x, ip.pos.y + crouchH + HEAD_CLEAR, ip.pos.z);
        const dist = _p.distanceTo(camera.position);

        // Line of sight to the head (staggered, low rate).
        if (shown) pl.losIn -= dt;
        if (shown && pl.losIn <= 0) {
          pl.losIn += LOS_EVERY;
          if (pl.losIn < 0) pl.losIn = LOS_EVERY;
          if (dist < FOE_RANGE + 5) {
            _head.x = ip.pos.x;
            _head.y = ip.pos.y + crouchH - 0.15;
            _head.z = ip.pos.z;
            pl.los = this.physics.lineClear(_eye, _head);
          } else pl.los = false;
        }

        _p.project(camera);
        if (_p.z < 1 && _p.z > -1) {
          const x = (_p.x * 0.5 + 0.5) * width;
          const y = (-_p.y * 0.5 + 0.5) * height;
          // Distance: shrink with range.
          const scale = THREE.MathUtils.clamp(20 / Math.max(dist, 0.1), 0.72, 1.15);
          tf = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
        }
        if (!(_p.z < 1 && _p.z > -1)) {
          pl.alpha = 0; // behind the camera: hide at once, don't fade at a stale spot
        } else if (shown) {
          // (A plate that is fading out only tracks its position, above.)
          const x = (_p.x * 0.5 + 0.5) * width;
          const y = (-_p.y * 0.5 + 0.5) * height;
          const range = team ? FULL_RANGE : FOE_RANGE;
          targetFull = pl.los && dist < range ? 1 : 0;
          // Fade the far end of the full plate.
          const rangeFade = THREE.MathUtils.clamp((range + 6 - dist) / 14, 0.55, 1);
          // Keep the crosshair clear: plates near screen centre fade back.
          const dc = Math.hypot(x - cx, y - cy);
          const crossFade = THREE.MathUtils.clamp(dc / CROSS_R, team ? 0.25 : 0.5, 1);
          targetAlpha = rangeFade * crossFade;
          // An opponent behind a wall or out of range is not shown at all (no marker).
          if (!team && targetFull === 0) targetAlpha = 0;

          if (p.name !== pl.shownName) {
            pl.name.textContent = p.name;
            pl.shownName = p.name;
          }
          const maxHp = snap.maxHealth ?? PLAYER.maxHealth;
          const hp = Math.max(0, Math.min(maxHp, Math.round(p.health)));
          if (hp !== pl.shownHealth) {
            pl.bar.style.transform = `scaleX(${(hp / maxHp).toFixed(3)})`;
            pl.shownHealth = hp;
            const low = hp < maxHp * 0.35;
            if (low !== pl.low) {
              pl.el.classList.toggle("low", low);
              pl.low = low;
            }
          }
          const col = team ? p.color : FOE_COLOR;
          if (col !== pl.color) {
            pl.color = col;
            pl.el.style.setProperty("--np", hexColor(col));
          }
        }
      }

      pl.alpha += (targetAlpha - pl.alpha) * kAlpha;
      pl.full += (targetFull - pl.full) * kFull;
      if (pl.alpha < 0.01 && targetAlpha === 0) pl.alpha = 0;
      this.write(pl, tf);
    }

    // Players who left the match.
    if (this.plates.size) {
      for (const [id, pl] of this.plates) {
        if (pl.seen === this.frame) continue;
        pl.el.remove();
        this.plates.delete(id);
      }
    }
  }

  private write(pl: Plate, tf: string) {
    if (tf !== pl.wTf) {
      pl.el.style.transform = tf;
      pl.wTf = tf;
    }
    const op = pl.alpha.toFixed(2);
    if (op !== pl.wOp) {
      pl.el.style.opacity = op;
      pl.wOp = op;
    }
    const info = pl.full.toFixed(2);
    if (info !== pl.wInfo) {
      pl.info.style.opacity = info;
      pl.wInfo = info;
    }
    // The chevron sits under the name; it is the only thing left when occluded.
    const chev = (0.55 + 0.45 * (1 - pl.full)).toFixed(2);
    if (chev !== pl.wChev) {
      pl.chev.style.opacity = chev;
      pl.wChev = chev;
    }
  }

  private create(p: PlayerSnapshot): Plate {
    const name = h("span", { class: "np-name" });
    const bar = h("i");
    const info = h("div", { class: "np-info" }, name, h("div", { class: "np-bar" }, bar));
    const chev = h("div", { class: "np-chev" });
    const el = h("div", { class: "nameplate" }, info, chev);
    el.style.opacity = "0";
    el.style.setProperty("--np", hexColor(p.color));
    this.el.append(el);
    const pl: Plate = {
      id: p.id,
      el,
      info,
      name,
      bar,
      chev,
      color: p.color,
      shownName: "",
      shownHealth: -1,
      low: false,
      losIn: (this.stagger++ % 7) * (LOS_EVERY / 7),
      los: false,
      mate: false,
      foe: false,
      full: 0,
      alpha: 0,
      seen: this.frame,
      wTf: "",
      wOp: "0",
      wInfo: "",
      wChev: "",
    };
    this.plates.set(p.id, pl);
    return pl;
  }

  clear() {
    for (const pl of this.plates.values()) pl.el.remove();
    this.plates.clear();
  }

  dispose() {
    this.clear();
    this.el.remove();
  }
}
