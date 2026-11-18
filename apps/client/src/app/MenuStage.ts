import * as THREE from "three";
import type { MapDef, PlayerSnapshot, WeaponId } from "@halogen/shared";
import { createCombatant, type Combatant } from "../render/Combatant";
import { FX_LAYER, type GameRenderer } from "../render/GameRenderer";

/**
 * Lobby backdrop: the player's operator standing in the centre of the screen
 * on the current map, idling, framed by a slowly breathing camera.
 */
export class MenuStage {
  private operator: Combatant | null = null;
  /** Two squadmates flanking the player a step behind (light LOD models, idle). */
  private squad: { av: Combatant; pos: THREE.Vector3; yaw: number; snap: PlayerSnapshot }[] = [];
  private readonly pos = new THREE.Vector3();
  private readonly toCam = new THREE.Vector3();
  private yaw = 0;
  private time = 0;
  private weapon: WeaponId = "vanta";
  private snap: PlayerSnapshot | null = null;
  /** Turn from mouse drags, eased; drifts back to facing the camera when let go. */
  private turn = 0;
  private turnTarget = 0;
  private dragging = false;
  /** Team-coloured glow on the floor under the operator (additive, FX layer, one draw). */
  private ring: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;

  private makeRing() {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, "rgba(255,255,255,0.55)");
    grad.addColorStop(0.45, "rgba(255,255,255,0.22)");
    grad.addColorStop(0.72, "rgba(255,255,255,0.5)");
    grad.addColorStop(0.78, "rgba(255,255,255,0.12)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: this.color, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending });
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.layers.set(FX_LAYER);
    ring.renderOrder = 2;
    this.gfx.scene.add(ring);
    return ring;
  }

  hide(on: boolean) {
    if (this.operator) this.operator.root.visible = !on;
    for (const m of this.squad) m.av.root.visible = !on;
    if (this.ring) this.ring.visible = !on;
  }

  /** Rotate the operator by a mouse drag (pixels). */
  drag(dx: number) {
    this.dragging = true;
    this.turnTarget += dx * 0.012;
  }

  release() {
    this.dragging = false;
  }

  constructor(
    private readonly gfx: GameRenderer,
    private color: number,
  ) {}

  /**
   * Stand the operator in sunlight with the sun behind the camera (front lit),
   * on open ground so the camera 3.4 m away isn't inside a wall.
   */
  setMap(map: MapDef) {
    const sun = new THREE.Vector3(map.sunDir.x, map.sunDir.y, map.sunDir.z).normalize();
    const field = this.gfx.ambient;
    let best = map.spawns[0].pos;
    let bestDir = new THREE.Vector3(-best.x, 0, -best.z).normalize();
    let bestScore = -Infinity;
    const p = new THREE.Vector3();
    for (const sp of map.spawns) {
      for (const turn of [0, 0.5, -0.5, 1, -1]) {
        // Camera toward the sun (rotated a little for variety), level.
        const d = new THREE.Vector3(sun.x, 0, sun.z).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
        let clear = true;
        for (let k = 0.6; k <= 4.2; k += 0.4) {
          if (field && field.heightAt(sp.pos.x + d.x * k, sp.pos.z + d.z * k) > sp.pos.y + 0.6) clear = false;
        }
        if (!clear) continue;
        p.set(sp.pos.x, sp.pos.y + 1.3, sp.pos.z);
        const lit = field ? field.sunVisibility(p, sun) : 1;
        // Behind the operator: something solid within ~6 m makes a better backdrop than open sky.
        let wall = 0;
        for (let k = 1.5; k <= 6; k += 1.5) if (field && field.heightAt(sp.pos.x - d.x * k, sp.pos.z - d.z * k) > sp.pos.y + 2) wall = 1;
        const score = lit * 3 + wall - Math.abs(turn) * 0.4;
        if (score > bestScore) {
          bestScore = score;
          best = sp.pos;
          bestDir = d;
        }
      }
    }
    this.pos.set(best.x, best.y, best.z);
    this.toCam.copy(bestDir);
    this.yaw = Math.atan2(-this.toCam.x, -this.toCam.z);
    this.clearSquad();
    this.ensure();
  }

  setLook(weapon: WeaponId, color: number) {
    this.weapon = weapon;
    if (color !== this.color) {
      this.color = color;
      this.operator?.dispose();
      this.operator = null;
      this.clearSquad();
    }
    this.ensure();
  }

  private ensure() {
    this.ring ??= this.makeRing();
    this.ring.material.color.set(this.color);
    this.ring.position.set(this.pos.x, this.pos.y + 0.02, this.pos.z);
    if (!this.operator) {
      this.operator = createCombatant("menu-operator", this.color, true);
      this.gfx.scene.add(this.operator.root);
    }
    if (this.squad.length === 0) this.buildSquad();
  }

  private clearSquad() {
    for (const m of this.squad) m.av.dispose();
    this.squad = [];
  }

  /** Squadmates 1.3 m to each side, 1 m behind, turned slightly in; skipped where a wall is. */
  private buildSquad() {
    const field = this.gfx.ambient;
    const right = new THREE.Vector3(-this.toCam.z, 0, this.toCam.x);
    const weapons: WeaponId[] = ["lance", "ravager"];
    [-1, 1].forEach((side, i) => {
      const pos = this.pos.clone().addScaledVector(right, side * 1.3).addScaledVector(this.toCam, -1.0);
      if (field && field.heightAt(pos.x, pos.z) > this.pos.y + 0.35) return;
      if (field) pos.y = Math.max(this.pos.y, field.heightAt(pos.x, pos.z));
      const av = createCombatant(`menu-squad${i}`, this.color);
      this.gfx.scene.add(av.root);
      const snap = blankSnapshot();
      snap.id = `menu-squad${i}`;
      snap.weapon = weapons[i];
      snap.color = this.color;
      snap.pos = { x: pos.x, y: pos.y, z: pos.z };
      this.squad.push({ av, pos, yaw: this.yaw - side * 0.22, snap });
    });
  }

  update(dt: number) {
    if (!this.operator) return;
    this.time += dt;
    const s = (this.snap ??= blankSnapshot());
    s.weapon = this.weapon;
    s.color = this.color;
    s.pos.x = this.pos.x;
    s.pos.y = this.pos.y;
    s.pos.z = this.pos.z;
    if (!this.dragging) this.turnTarget *= Math.exp(-dt * 0.6);
    this.turn += (this.turnTarget - this.turn) * (1 - Math.exp(-dt * 10));
    // Breathing: the chest rises and settles (a rigged model with no clips still looks alive).
    const breathe = Math.sin(this.time * 1.7) * 0.025 - 0.04;
    this.operator.update(s, this.pos, this.yaw + this.turn, breathe, dt);
    for (const m of this.squad) m.av.update(m.snap, m.pos, m.yaw, -0.06, dt);
    if (this.ring) this.ring.material.opacity = 0.45 + Math.sin(this.time * 2.1) * 0.08;
    // Camera: a low hero angle in front of the operator, drifting a few degrees.
    const cam = this.gfx.camera;
    const sway = Math.sin(this.time * 0.25) * 0.09;
    const c = Math.cos(sway),
      sn = Math.sin(sway);
    const dx = this.toCam.x * c - this.toCam.z * sn;
    const dz = this.toCam.x * sn + this.toCam.z * c;
    cam.position.set(this.pos.x + dx * 3.9, this.pos.y + 0.9 + Math.sin(this.time * 0.4) * 0.02, this.pos.z + dz * 3.9);
    // Aim below the waist: the operator sits in the upper frame, clear of the Play button.
    cam.lookAt(this.pos.x, this.pos.y + 0.55, this.pos.z);
    if (cam.fov !== 46) {
      cam.fov = 46;
      cam.updateProjectionMatrix();
    }
  }

  dispose() {
    this.operator?.dispose();
    this.operator = null;
    this.clearSquad();
    if (this.ring) {
      this.ring.removeFromParent();
      this.ring.geometry.dispose();
      this.ring.material.map?.dispose();
      this.ring.material.dispose();
      this.ring = null;
    }
  }
}

const blankSnapshot = (): PlayerSnapshot => ({
  id: "menu-operator",
  name: "",
  color: 0,
  isBot: true,
  pos: { x: 0, y: 0, z: 0 },
  vel: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  crouch: 0,
  grounded: true,
  sliding: false,
  sprinting: false,
  alive: true,
  health: 100,
  respawnIn: 0,
  protectedFor: 0,
  slot: 0,
  weapon: "vanta",
  loadout: { primary: "vanta", secondary: "sting" },
  ammo: [30, 12],
  fireMode: "auto",
  reload: -1,
  draw: 1,
  ads: 0,
  spread: 0,
  recoilPitch: 0,
  recoilYaw: 0,
  kills: 0,
  deaths: 0,
  assists: 0,
  score: 0,
  streak: 0,
  shotsFired: 0,
  shotsHit: 0,
  headshots: 0,
  lastInputSeq: 0,
});
