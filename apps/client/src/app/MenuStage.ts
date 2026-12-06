import * as THREE from "three";
import type { MapDef, PlayerSnapshot, WeaponId } from "@halogen/shared";
import { createCombatant, type Combatant } from "../render/Combatant";
import { FX_LAYER, type GameRenderer } from "../render/GameRenderer";

/** Lobby framing and look (full-detail operator model, the whole body in view). */
const CAM_DIST = 3.25;
const CAM_FOV = 44;
/** Soft key + fill on the operator (RiggedAvatar `uStudio`); rim stays off. */
const STUDIO_LIGHT = 0.6;
/** Stand in the shouldered aimed idle instead of the relaxed idle. */
const HOLD_AIM = false;

/** Where the lobby studio stands: far from every map, so only the studio is ever in view. */
const STUDIO_AT = new THREE.Vector3(6000, 0, 6000);
const TEX = `${import.meta.env.BASE_URL}textures/`;

/**
 * Lobby backdrop: the player's operator standing in the centre of the screen in a dark
 * studio (matte concrete floor and walls with real textures, brand-colour light strips), idling,
 * framed by a slowly breathing camera.
 */
export class MenuStage {
  private operator: Combatant | null = null;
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
  /** Big angular HALOGEN emblem standing behind the operator (FX layer, one draw). */
  private emblem: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  /** The studio room around the operator. */
  private studio: THREE.Group | null = null;

  /**
   * A dark, matte room: worn concrete floor, precast concrete walls and ceiling, lit by the scene's
   * light plus a faint self-lit copy of each texture so no wall goes black. Amber strips mark the back wall.
   */
  private makeStudio() {
    const loader = new THREE.TextureLoader();
    // Colour maps are turned grey once loaded: matte charcoal, whatever tint the photo had.
    const tex = (file: string, srgb: boolean, rx: number, ry: number) => {
      const t = loader.load(`${TEX}${file}`, (loaded) => {
        if (!srgb) return;
        const img = loaded.image as HTMLImageElement;
        const cv = document.createElement("canvas");
        cv.width = img.width;
        cv.height = img.height;
        const ctx = cv.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, cv.width, cv.height);
        for (let i = 0; i < px.data.length; i += 4) {
          const l = px.data[i] * 0.299 + px.data[i + 1] * 0.587 + px.data[i + 2] * 0.114;
          px.data[i] = px.data[i + 1] = px.data[i + 2] = l;
        }
        ctx.putImageData(px, 0, 0);
        (loaded as { image: unknown }).image = cv;
        loaded.needsUpdate = true;
      });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(rx, ry);
      t.anisotropy = 8;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    const surface = (name: string, rx: number, ry: number, tint: number, glow: number) => {
      const diff = tex(`${name}_diff.jpg`, true, rx, ry);
      return new THREE.MeshStandardMaterial({
        color: tint,
        map: diff,
        normalMap: tex(`${name}_nor.jpg`, false, rx, ry),
        roughnessMap: tex(`${name}_rough.jpg`, false, rx, ry),
        roughness: 1,
        metalness: 0,
        emissive: 0x777777,
        emissiveMap: diff,
        emissiveIntensity: glow,
      });
    };
    const g = new THREE.Group();
    const plane = (w: number, h: number, m: THREE.Material, x: number, y: number, z: number, rx: number, ry: number) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, 0);
      mesh.receiveShadow = true;
      g.add(mesh);
      return mesh;
    };
    const floor = surface("concrete_floor_worn_001", 6, 6, 0x55575c, 0.5);
    const wall = surface("concrete_wall_008", 4, 2, 0x808285, 0.55);
    const side = surface("concrete_wall_008", 3, 2, 0x4c4d50, 0.5);
    const roof = surface("concrete_wall_008", 4, 4, 0x18191b, 0.4);
    plane(16, 16, floor, 0, 0, 0, -Math.PI / 2, 0);
    plane(16, 7, wall, 0, 3.5, -2.8, 0, 0);
    plane(16, 7, side, -5, 3.5, 0, 0, Math.PI / 2);
    plane(16, 7, side, 5, 3.5, 0, 0, -Math.PI / 2);
    plane(16, 16, roof, 0, 6.5, 0, Math.PI / 2, 0);
    // Amber light strips on the back wall: one along the floor, two upright either side of the emblem.
    const strip = new THREE.MeshBasicMaterial({ color: 0x22d3c5, toneMapped: false, fog: false });
    const bar = (w: number, h: number, x: number, y: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), strip);
      m.position.set(x, y, -2.77);
      g.add(m);
    };
    bar(7, 0.05, 0, 0.1);
    bar(0.05, 3.4, -2.6, 1.9);
    bar(0.05, 3.4, 2.6, 1.9);
    this.gfx.scene.add(g);
    return g;
  }

  /** The emblem: two slanted brand-colour blades with a soft glow, drawn once into a texture. */
  private makeEmblem() {
    const W = 512,
      H = 640;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    const blade = (pts: [number, number][]) => {
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts.slice(1)) g.lineTo(p[0], p[1]);
      g.closePath();
    };
    const shapes: [number, number][][] = [
      // Upper blade sweeping right, lower blade sweeping left: a stylised bolt / "H" cut.
      [[150, 70], [470, 70], [400, 210], [215, 210], [150, 330], [60, 330]],
      [[360, 300], [450, 300], [360, 570], [40, 570], [110, 430], [295, 430]],
    ];
    g.save();
    g.shadowColor = "rgba(34, 211, 197, 0.6)";
    g.shadowBlur = 26;
    for (const sh of shapes) {
      blade(sh);
      const grad = g.createLinearGradient(0, 60, 0, 580);
      grad.addColorStop(0, "#5cf0e0");
      grad.addColorStop(0.5, "#22d3c5");
      grad.addColorStop(1, "#0e8a82");
      g.fillStyle = grad;
      g.fill();
    }
    g.restore();
    // Faint inner bevel line for a machined edge.
    g.strokeStyle = "rgba(210, 255, 250, 0.45)";
    g.lineWidth = 3;
    for (const sh of shapes) {
      blade(sh);
      g.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // Constant transparency (never toggled): FX layer, outside the depth pre-pass.
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.82, depthWrite: false, toneMapped: false, fog: false });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 2.5 * (H / W)), mat);
    mesh.layers.set(FX_LAYER);
    mesh.renderOrder = 1;
    this.gfx.scene.add(mesh);
    return mesh;
  }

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
    if (this.studio) this.studio.visible = !on;
    if (this.ring) this.ring.visible = !on;
    if (this.emblem) this.emblem.visible = !on;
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

  /** Stand the operator in the studio, facing the camera. */
  setStudio() {
    this.pos.copy(STUDIO_AT);
    this.toCam.set(0, 0, 1);
    this.yaw = Math.atan2(-this.toCam.x, -this.toCam.z);
    this.ensure();
  }

  setLook(weapon: WeaponId, color: number) {
    this.weapon = weapon;
    if (color !== this.color) {
      this.color = color;
      this.operator?.dispose();
      this.operator = null;
    }
    this.ensure();
  }

  private ensure() {
    if (!this.studio) {
      this.studio = this.makeStudio();
      this.studio.position.copy(this.pos);
    }
    this.ring ??= this.makeRing();
    // Brand-colour glow under the operator (the team still shows on the armband).
    this.ring.material.color.set(0x22d3c5);
    this.emblem ??= this.makeEmblem();
    // 2.2 m behind the operator, on the back wall, facing the camera.
    const back = this.toCam.clone().multiplyScalar(-2.5);
    this.emblem.position.set(this.pos.x + back.x, this.pos.y + 1.55, this.pos.z + back.z);
    this.emblem.lookAt(this.pos.x + this.toCam.x * 10, this.pos.y + 1.55, this.pos.z + this.toCam.z * 10);
    this.ring.position.set(this.pos.x, this.pos.y + 0.02, this.pos.z);
    if (!this.operator) {
      this.operator = createCombatant("menu-operator", this.color, true);
      this.gfx.scene.add(this.operator.root);
    }
    // No rim on the lobby model: it read as orange edges. A soft studio key + fill instead (rigged operators only).
    const op = this.operator as { setHighlight?: (c: number, s: number) => void; setStudioLight?: (s: number) => void; holdAim?: boolean };
    op.setHighlight?.(0, 0);
    op.setStudioLight?.(STUDIO_LIGHT);
    if (op.holdAim !== undefined) op.holdAim = HOLD_AIM;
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
    if (this.ring) this.ring.material.opacity = 0.45 + Math.sin(this.time * 2.1) * 0.08;
    // Camera: a low hero angle in front of the operator, drifting a few degrees.
    const cam = this.gfx.camera;
    const sway = Math.sin(this.time * 0.25) * 0.09;
    const c = Math.cos(sway),
      sn = Math.sin(sway);
    const dx = this.toCam.x * c - this.toCam.z * sn;
    const dz = this.toCam.x * sn + this.toCam.z * c;
    cam.position.set(this.pos.x + dx * CAM_DIST, this.pos.y + 1.05 + Math.sin(this.time * 0.4) * 0.02, this.pos.z + dz * CAM_DIST);
    // Aim at the belt line: the whole operator fills the open centre of the lobby, boots to helmet.
    cam.lookAt(this.pos.x, this.pos.y + 0.93, this.pos.z);
    if (cam.fov !== CAM_FOV) {
      cam.fov = CAM_FOV;
      cam.updateProjectionMatrix();
    }
  }

  dispose() {
    this.operator?.dispose();
    this.operator = null;
    if (this.studio) {
      this.studio.removeFromParent();
      this.studio.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        const mat = m.material as THREE.MeshStandardMaterial;
        mat.map?.dispose();
        mat.normalMap?.dispose();
        mat.roughnessMap?.dispose();
        mat.dispose();
      });
      this.studio = null;
    }
    if (this.emblem) {
      this.emblem.removeFromParent();
      this.emblem.geometry.dispose();
      this.emblem.material.map?.dispose();
      this.emblem.material.dispose();
      this.emblem = null;
    }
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
  weapon: "vanta",
  loadout: { weapon: "vanta" },
  ammo: 30,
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
  points: 0,
  streak: 0,
  shotsFired: 0,
  shotsHit: 0,
  headshots: 0,
  lastInputSeq: 0,
});
