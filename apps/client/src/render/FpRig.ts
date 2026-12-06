import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * Animated first-person arms and weapon: "M4 - FPS Weapon Animations Pack (v.1)" by BarcodeGames
 * (Sketchfab, CC BY 4.0), public/models/fp/m4.glb. The Vanta is the pack's own M4; the other guns are
 * mounted on its weapon bones, with the left arm moved onto each one's handguard. The pack's camera joint is
 * placed on the view camera, so the framing is the author's. Clips are sampled by game state (draw
 * progress, reload progress, time since the shot) rather than played freely, so they stay in step with the sim.
 */

/** Where the motion sits inside each clip's time line (seconds). */
const SPAN = {
  Draw: [8.967, 9.967],
  Fire: [7.533, 8.167],
  Reload: [0.034, 3.466],
  Reload_Empty: [3.734, 7.466],
} as const;
type Clip = keyof typeof SPAN;

export interface FpPose {
  /** 0..1 draw progress (1 = ready). */
  draw: number;
  /** 0..1 reload progress, or -1. */
  reload: number;
  /** The magazine was empty when this reload began. */
  empty: boolean;
  /** Seconds since the last shot. */
  sinceShot: number;
  /** 0 hip .. 1 aiming. */
  ads: number;
  /** 0..1 through the time between shots (1 = ready), for a bolt worked after each shot. */
  cycle: number;
}

/** Where one gun's muzzle, ejection port and sight line are on the rig. */
interface Mount {
  muzzle: THREE.Object3D;
  eject: THREE.Object3D;
  adsOffset: THREE.Vector3;
  /** The gun's own objects (hidden while another gun is held). */
  parts: THREE.Object3D[];
  /** Rear stock pieces, hidden while aiming (they would run back into the eye). */
  stock: THREE.Object3D[];
  /** No magazine (double barrel): shells the left hand carries in instead, only seen during a reload. */
  shells: THREE.Object3D | null;
  /** Left arm shift (root space) with the hand on the gun, and while it is away reloading. */
  hand: THREE.Vector3;
  reach: THREE.Vector3;
  bolt?: THREE.Object3D;
}

/** Another gun held by the rig's arms (its trigger on the M4's, its parts riding the M4's bones). */
export interface FpGun {
  root: THREE.Object3D;
  muzzleNode: THREE.Object3D;
  /** Where the left hand holds the gun (gun space). */
  supportGrip: THREE.Vector3;
  ejectPort: THREE.Vector3;
  sightY: number;
  adsZ: number;
}

/**
 * Cut a mounted gun's rear stock into its own meshes (gun space: trigger at the origin, +Z back): triangles
 * behind the grip and above it, so they can be hidden while aiming. Returns the stock meshes.
 */
const splitStock = (root: THREE.Object3D) => {
  root.updateMatrixWorld(true);
  const toGun = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const out: THREE.Object3D[] = [];
  const c = new THREE.Vector3(),
    v = new THREE.Vector3();
  for (const mesh of meshes) {
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const index = geo.index ? Array.from(geo.index.array) : Array.from({ length: pos.count }, (_, i) => i);
    const m = new THREE.Matrix4().multiplyMatrices(toGun, mesh.matrixWorld);
    const front: number[] = [],
      back: number[] = [];
    for (let t = 0; t + 2 < index.length; t += 3) {
      c.set(0, 0, 0);
      for (let k = 0; k < 3; k++) c.add(v.fromBufferAttribute(pos, index[t + k]).applyMatrix4(m));
      c.divideScalar(3);
      const isStock = c.z > 0.12 || (c.z > 0.062 && c.y > -0.004);
      (isStock ? back : front).push(index[t], index[t + 1], index[t + 2]);
    }
    if (!back.length) continue;
    const frontGeo = geo.clone();
    frontGeo.setIndex(front);
    const backGeo = geo.clone();
    backGeo.setIndex(back);
    mesh.geometry = frontGeo;
    const stock = new THREE.Mesh(backGeo, mesh.material);
    stock.frustumCulled = false;
    mesh.add(stock);
    out.push(stock);
  }
  return out;
};

/** Distance (m) from the eye to the trigger of a mounted gun while aiming: close enough for clear sights, far enough that the hands stay small. */
const SIGHT_DISTANCE = -0.22;

/** Where the pack's left hand holds the M4's handguard, forward of the trigger (m). */
const SUPPORT_Z = -0.255;

/**
 * How each mounted gun is fitted: size, a shift from the trigger and a correction of the left hand's place
 * (m: right, up, forward is -z). The left hand is first put on the gun's own support grip automatically.
 * A real MP5 is short and slim: a little larger sits better in these hands.
 */
const FIT: Record<string, { scale?: number; shift?: [number, number, number]; hand?: [number, number, number] }> = {
  hornet: { scale: 1.16, shift: [0, 0.008, -0.004] },
};

/**
 * The underside of a gun at `z` (root space): rays cast up its centre line, the middle hit, so a long smooth
 * handguard counts as much as a detailed rail and one swivel doesn't decide it. `skip` leaves out a subtree.
 */
const underside = (o: THREE.Object3D, x: number, z: number, skip?: THREE.Object3D) => {
  const meshes: THREE.Object3D[] = [];
  const visit = (n: THREE.Object3D) => {
    if (n === skip) return;
    if ((n as THREE.Mesh).isMesh) meshes.push(n);
    n.children.forEach(visit);
  };
  visit(o);
  const ray = new THREE.Raycaster();
  const up = new THREE.Vector3(0, 1, 0);
  const hits: number[] = [];
  for (const dz of [-0.025, -0.0125, 0, 0.0125, 0.025]) {
    for (const dx of [-0.006, 0, 0.006]) {
      ray.set(new THREE.Vector3(x + dx, -0.8, z + dz), up);
      const hit = ray.intersectObjects(meshes, false)[0];
      if (hit) hits.push(hit.point.y);
    }
  }
  return hits.sort((a, b) => a - b)[hits.length >> 1] ?? NaN;
};

/** Two shells for a gun without a magazine, brass end back. */
const shellPair = () => {
  const group = new THREE.Group();
  const hull = new THREE.MeshStandardMaterial({ color: 0xb3261e, roughness: 0.55 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.35, metalness: 0.8 });
  const body = new THREE.CylinderGeometry(0.0105, 0.0105, 0.052, 14).rotateX(Math.PI / 2);
  const base = new THREE.CylinderGeometry(0.0112, 0.0112, 0.014, 14).rotateX(Math.PI / 2);
  for (const x of [-0.012, 0.012]) {
    const a = new THREE.Mesh(body, hull);
    a.position.set(x, 0, -0.007);
    const b = new THREE.Mesh(base, brass);
    b.position.set(x, 0, 0.026);
    a.frustumCulled = b.frustumCulled = false;
    group.add(a, b);
  }
  return group;
};

export class FpRig {
  static m4: FpRig | null = null;

  readonly root = new THREE.Group();
  /** The held gun's muzzle and ejection port, riding the weapon bone. */
  muzzle: THREE.Object3D;
  eject: THREE.Object3D;
  /** Offset that brings the held gun's sight line onto the screen centre when aiming. */
  adsOffset: THREE.Vector3;
  private readonly mounts = new Map<string, Mount>();
  /** The nodes the M4's body and magazine ride, and the trigger's place (root space, idle pose). */
  private carriers: { body: THREE.Object3D; mag: THREE.Object3D | null } | null = null;
  private readonly trigger = new THREE.Vector3();
  /** The M4's handguard underside and magazine bounds (root space, idle), to fit other guns against. */
  private m4Under = 0;
  private readonly m4Mag = new THREE.Box3();
  /** The left arm hangs from this node, so it can be moved onto another gun's handguard. */
  private readonly leftShift = new THREE.Group();
  private leftHand: THREE.Object3D | null = null;
  /** The left hand's place on the gun at idle (weapon bone space). */
  private readonly idleHand = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();

  private constructor(scene: THREE.Object3D, clips: THREE.AnimationClip[]) {
    this.mixer = new THREE.AnimationMixer(scene);
    for (const name of Object.keys(SPAN) as Clip[]) {
      const clip = clips.find((c) => c.name === name);
      if (!clip) continue;
      const a = this.mixer.clipAction(clip);
      a.play();
      a.paused = true;
      a.setEffectiveWeight(0);
      this.actions.set(name, a);
    }
    this.sample("Fire", 0);
    scene.updateMatrixWorld(true);

    let camJoint: THREE.Object3D | null = null;
    let main: THREE.Mesh | null = null;
    scene.traverse((o) => {
      if (!camJoint && o.name.startsWith("FPS_Camera_j")) camJoint = o;
      if (!main && o.name.startsWith("Main_M4") && (o as THREE.Mesh).isMesh) main = o as THREE.Mesh;
      const m = o as THREE.Mesh;
      if (m.isMesh) m.frustumCulled = false; // skinned: bounds don't follow the bones
    });
    const cam = camJoint as THREE.Object3D | null;
    // The receiver / barrel mesh: a rigid part riding the weapon bone.
    const gun = main as THREE.Mesh | null;
    // The camera joint onto the view camera (its own -Z is the view direction).
    // Position and rotation only: the joint carries the file's unit scale, which must not be inverted.
    const view = new THREE.Matrix4();
    if (cam) view.compose(cam.getWorldPosition(new THREE.Vector3()), cam.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(1, 1, 1)).invert();
    const holder = new THREE.Group();
    view.decompose(holder.position, holder.quaternion, holder.scale);
    holder.add(scene);
    this.root.add(holder);
    this.root.updateMatrixWorld(true);

    const m4: Mount = { muzzle: new THREE.Object3D(), eject: new THREE.Object3D(), adsOffset: new THREE.Vector3(), parts: [], stock: [], hand: new THREE.Vector3(), reach: new THREE.Vector3(), shells: null };
    this.mounts.set("vanta", m4);
    this.muzzle = m4.muzzle;
    this.eject = m4.eject;
    this.adsOffset = m4.adsOffset;
    const meshes = new Map<string, THREE.Mesh>();
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      meshes.set(o.name, mesh);
      // Everything that is the M4 (body, magazines, rounds, bolt, trigger); the arms use other materials.
      if (/M4_D|Bullet/i.test((mesh.material as THREE.Material).name)) m4.parts.push(mesh);
    });
    const parentOf = (prefix: string) => [...meshes].find(([n]) => n.startsWith(prefix))?.[1].parent ?? null;
    const trig = [...meshes].find(([n]) => n.startsWith("Trigger_M4"))?.[1];
    if (trig) new THREE.Box3().setFromObject(trig).getCenter(this.trigger);
    const body = parentOf("Main_M4");
    if (body) this.carriers = { body, mag: parentOf("Mag1_M4") };
    // The pack parks a second magazine behind the camera and never brings it in: not drawn.
    const parked = parentOf("Mag2_M4");
    if (parked) parked.visible = false;
    const mag1 = this.carriers?.mag;
    if (mag1) this.m4Mag.setFromObject(mag1);

    let leftArm: THREE.Object3D | null = null;
    scene.traverse((o) => {
      if (!leftArm && /^LeftArm_/.test(o.name)) leftArm = o;
      if (!this.leftHand && /^LeftHand_/.test(o.name)) this.leftHand = o;
    });
    const arm = leftArm as THREE.Object3D | null;
    if (arm?.parent && this.leftHand && body) {
      arm.parent.add(this.leftShift);
      this.leftShift.add(arm);
      this.root.updateMatrixWorld(true);
      body.worldToLocal(this.leftHand.getWorldPosition(this.idleHand));
    }

    if (gun) {
      this.m4Under = underside(gun, this.trigger.x, this.trigger.z + SUPPORT_Z);
      // The gun's own geometry (posed): the muzzle is its furthest point forward, the sight its top.
      const pos = gun.geometry.attributes.position;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < pos.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(gun.matrixWorld));
      const tip = pts.reduce((a, b) => (b.z < a.z ? b : a));
      const front = pts.filter((p) => p.z < tip.z + 0.02);
      const muzzleAt = front.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(front.length);
      const carrier = gun.parent ?? gun;
      const attach = (node: THREE.Object3D, at: THREE.Vector3) => {
        m4.parts.push(node);
        carrier.add(node);
        node.position.copy(carrier.worldToLocal(at.clone()));
        // Unit world scale and the view's orientation, so the muzzle flash faces the camera as on other guns.
        carrier.getWorldScale(node.scale).set(1 / node.scale.x, 1 / node.scale.y, 1 / node.scale.z);
        node.quaternion.copy(carrier.getWorldQuaternion(new THREE.Quaternion()).invert());
      };
      attach(m4.muzzle, muzzleAt);
      attach(m4.eject, new THREE.Vector3(muzzleAt.x + 0.02, muzzleAt.y, muzzleAt.z * 0.45));
      // The sight line: the highest point near the barrel's centre line.
      const top = pts.filter((p) => Math.abs(p.x - muzzleAt.x) < 0.008).reduce((a, b) => (b.y > a.y ? b : a), tip);
      m4.adsOffset.set(-muzzleAt.x, -top.y + 0.008, 0.05);
    }
  }

  has(id: string) {
    return this.mounts.has(id);
  }

  /**
   * Put another gun in the arms' hands: its trigger where the M4's is, its body on the M4's weapon bone and its
   * magazine on both magazine bones, so the pack's draw, fire and reload carry it. Returns false without a rig.
   */
  mount(id: string, gun: FpGun) {
    const c = this.carriers;
    if (!c) return false;
    // Measure with the rig at the origin: it may already be hanging in front of the camera.
    const holder = this.root.parent;
    this.root.removeFromParent();
    this.leftShift.position.set(0, 0, 0);
    this.sample("Fire", 1);
    this.root.add(gun.root);
    // The trigger was measured the same way, so it is already in root space.
    const fit = FIT[id] ?? {};
    const scale = fit.scale ?? 1;
    gun.root.position.copy(this.trigger).add(new THREE.Vector3(...(fit.shift ?? [0, 0, 0])));
    gun.root.scale.setScalar(scale);
    this.root.updateMatrixWorld(true);
    const eject = new THREE.Object3D();
    eject.position.copy(gun.ejectPort);
    gun.root.add(eject);
    const at = gun.root.position;
    const parts: THREE.Object3D[] = [gun.root];
    // Aiming: the sight line on the screen centre, every gun with its trigger the same distance from the eye (the stock is hidden).
    const adsOffset = new THREE.Vector3(-at.x, -(at.y + gun.sightY * scale), SIGHT_DISTANCE - at.z);
    gun.root.traverse((o) => (o.frustumCulled = false));
    const magazine = gun.root.getObjectByName("mag");
    const bolt = gun.root.getObjectByName("bolt");

    // Left hand onto this gun's support grip: along it, and up or down to its underside.
    const supportZ = at.z + gun.supportGrip.z * scale;
    const under = underside(gun.root, at.x, supportZ, magazine);
    const lift = under - this.m4Under;
    const hand = new THREE.Vector3(0, Number.isFinite(lift) ? lift : 0, supportZ - (this.trigger.z + SUPPORT_Z));
    hand.add(new THREE.Vector3(...(fit.hand ?? [0, 0, 0])));
    // Reloading, the hand works where this gun's magazine is.
    const reach = new THREE.Vector3();
    if (magazine) {
      // The hand takes a magazine by its lower end.
      const box = new THREE.Box3().setFromObject(magazine);
      // (a flush box magazine must not lift the hand up over the sights).
      reach.set(0, THREE.MathUtils.clamp(box.min.y - this.m4Mag.min.y, -0.09, 0.02), (box.min.z + box.max.z - this.m4Mag.min.z - this.m4Mag.max.z) / 2);
    }

    const stock = splitStock(gun.root);
    c.body.attach(gun.root);
    let shells: THREE.Object3D | null = null;
    if (magazine) {
      c.mag?.attach(magazine);
      parts.push(magazine);
      // A magazine is never "stock": show any part the split put aside.
      magazine.traverse((o) => {
        const i = stock.indexOf(o);
        if (i >= 0) stock.splice(i, 1);
      });
    } else if (c.mag) {
      shells = shellPair();
      // Where the M4's magazine goes in, high enough to show above the fingers.
      this.m4Mag.getCenter(shells.position).setY(this.m4Mag.max.y - 0.02);
      this.root.add(shells);
      c.mag.attach(shells);
      shells.visible = false;
    }
    for (const p of parts) p.visible = false;
    this.mounts.set(id, { muzzle: gun.muzzleNode, eject, adsOffset, parts, stock, hand, reach, bolt, shells });
    holder?.add(this.root);
    return true;
  }

  /** Hold the gun mounted as `id` ("vanta" = the pack's own M4). */
  show(id: string) {
    const held = this.mounts.get(id);
    if (!held) return;
    for (const m of this.mounts.values()) {
      for (const p of m.parts) p.visible = m === held;
      if (m.shells) m.shells.visible = false;
    }
    this.muzzle = held.muzzle;
    this.eject = held.eject;
    this.adsOffset = held.adsOffset;
  }

  private sample(name: Clip, k: number) {
    const [a, b] = SPAN[name];
    for (const [n, action] of this.actions) action.setEffectiveWeight(n === name ? 1 : 0);
    const action = this.actions.get(name);
    if (action) action.time = a + (b - a) * Math.min(1, Math.max(0, k));
    this.mixer.update(0);
  }

  /** Pose the arms and gun for this frame. */
  update(p: FpPose) {
    const held = [...this.mounts.values()].find((m) => m.muzzle === this.muzzle);
    if (!held) return;
    for (const s of held.stock) s.visible = p.ads < 0.55;
    const reloading = p.draw >= 1 && p.reload >= 0;
    if (held.shells) held.shells.visible = reloading;
    if (p.draw < 1) this.sample("Draw", p.draw);
    else if (p.reload >= 0) this.sample(p.empty && !held.shells ? "Reload_Empty" : "Reload", p.reload);
    else this.sample("Fire", Math.min(1, p.sinceShot / (SPAN.Fire[1] - SPAN.Fire[0])));
    this.placeLeftHand(held);
    if (held.bolt) {
      // Lift, pull back and close the bolt after each shot.
      const t = p.draw >= 1 && p.reload < 0 ? THREE.MathUtils.clamp((p.cycle - 0.2) / 0.55, 0, 1) : 0;
      const sweep = Math.sin(Math.PI * t);
      held.bolt.rotation.z = sweep * 1.1;
      held.bolt.position.z = (held.bolt.userData.baseZ ??= held.bolt.position.z) + Math.max(0, sweep - 0.4) * 0.12;
    }
  }

  /** Move the left arm onto the held gun; blend to the magazine's place as the hand leaves the handguard. */
  private placeLeftHand(held: Mount) {
    const parent = this.leftShift.parent;
    const body = this.carriers?.body;
    if (!parent || !body || !this.leftHand) return;
    this.leftShift.position.set(0, 0, 0);
    this.root.updateWorldMatrix(true, false);
    body.updateWorldMatrix(true, false);
    this.leftShift.updateWorldMatrix(true, true);
    const away = this.root.worldToLocal(this.leftHand.getWorldPosition(this.v)).distanceTo(this.root.worldToLocal(body.localToWorld(this.w.copy(this.idleHand))));
    const onGun = 1 - THREE.MathUtils.smoothstep(away, 0.03, 0.12);
    // Root space → the shift node's parent space (directions only).
    this.v.copy(held.reach).lerp(held.hand, onGun).applyMatrix3(new THREE.Matrix3().setFromMatrix4(this.root.matrixWorld));
    this.leftShift.position.copy(this.v.applyMatrix3(new THREE.Matrix3().setFromMatrix4(parent.matrixWorld).invert()));
  }

  static async load() {
    if (this.m4) return;
    try {
      const gltf = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/fp/m4.glb`);
      // Spec-gloss materials (three.js no longer reads them): rebuild them from their colour textures.
      const json = gltf.parser.json as { materials?: { name?: string; extensions?: Record<string, { diffuseTexture?: { index: number } }> }[] };
      const colour = new Map<string, THREE.Texture>();
      for (const m of json.materials ?? []) {
        const t = m.extensions?.KHR_materials_pbrSpecularGlossiness?.diffuseTexture?.index;
        if (t === undefined || !m.name) continue;
        const tex = (await gltf.parser.getDependency("texture", t)) as THREE.Texture;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        colour.set(m.name, tex);
      }
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const src = mesh.material as THREE.MeshStandardMaterial;
        const metal = /M4|Bullet/i.test(src.name);
        mesh.material = new THREE.MeshStandardMaterial({
          name: src.name,
          map: colour.get(src.name) ?? src.map,
          normalMap: src.normalMap,
          roughness: metal ? 0.45 : 0.78,
          metalness: metal ? 0.45 : 0,
          side: src.side,
        });
      });
      this.m4 = new FpRig(gltf.scene, gltf.animations);
    } catch (e) {
      console.warn("first-person M4:", e);
    }
  }
}
