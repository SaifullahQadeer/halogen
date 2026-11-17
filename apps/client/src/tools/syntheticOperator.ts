/**
 * Dev-only test fixture: a stick-figure character on a Mixamo-named rig (cm
 * units under a 0.01 root, facing +Z) with synthetic clips, exported through
 * the same GLB path as real assets (`operator-test*.glb`, `operators-test.json`).
 * Exercises OperatorLibrary/RiggedAvatar before real Mixamo files exist.
 */
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

type V3 = [number, number, number];
const RIG: [string, string | null, V3][] = [
  ["Hips", null, [0, 100, 0]],
  ["Spine", "Hips", [0, 10, 0]],
  ["Spine1", "Spine", [0, 12, 0]],
  ["Spine2", "Spine1", [0, 13, 0]],
  ["Neck", "Spine2", [0, 14, 0]],
  ["Head", "Neck", [0, 9, 2]],
  ["HeadTop_End", "Head", [0, 19, 0]],
  ["LeftShoulder", "Spine2", [7, 11, 0]],
  ["LeftArm", "LeftShoulder", [11, 0, 0]],
  ["LeftForeArm", "LeftArm", [27, 0, 0]],
  ["LeftHand", "LeftForeArm", [25, 0, 0]],
  ["LeftHandMiddle1", "LeftHand", [9, 0, 0]],
  ["RightShoulder", "Spine2", [-7, 11, 0]],
  ["RightArm", "RightShoulder", [-11, 0, 0]],
  ["RightForeArm", "RightArm", [-27, 0, 0]],
  ["RightHand", "RightForeArm", [-25, 0, 0]],
  ["RightHandMiddle1", "RightHand", [-9, 0, 0]],
  ["LeftUpLeg", "Hips", [9, -6, 0]],
  ["LeftLeg", "LeftUpLeg", [0, -44, 0]],
  ["LeftFoot", "LeftLeg", [0, -42, 0]],
  ["LeftToeBase", "LeftFoot", [0, -6, 12]],
  ["RightUpLeg", "Hips", [-9, -6, 0]],
  ["RightLeg", "RightUpLeg", [0, -44, 0]],
  ["RightFoot", "RightLeg", [0, -42, 0]],
  ["RightToeBase", "RightFoot", [0, -6, 12]],
];
const N = (b: string) => `mixamorig${b}`;

const q = (x: number, y: number, z: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray() as number[];

/** Rifle-ready upper body (arms forward, left hand ahead on the handguard). */
const ARMS: Record<string, number[]> = {
  RightArm: q(0.3, 1.25, -0.25),
  RightForeArm: q(0, 1.2, 0),
  LeftArm: q(0.25, -1.0, 0.3),
  LeftForeArm: q(0, -0.6, 0),
};

const clip = (name: string, dur: number, legs: (t: number) => number, extra: (t: number) => Record<string, number[]> = () => ({})) => {
  const times = Array.from({ length: 13 }, (_, i) => (i / 12) * dur);
  const tracks: THREE.KeyframeTrack[] = [];
  const per = new Map<string, number[]>();
  const push = (bone: string, v: number[]) => {
    if (!per.has(bone)) per.set(bone, []);
    per.get(bone)!.push(...v);
  };
  const hips: number[] = [];
  for (const t of times) {
    const ph = (t / dur) * Math.PI * 2;
    const sw = legs(ph);
    push("LeftUpLeg", q(sw, 0, 0));
    push("RightUpLeg", q(-sw, 0, 0));
    push("LeftLeg", q(-Math.max(0, -sw) * 1.2, 0, 0));
    push("RightLeg", q(-Math.max(0, sw) * 1.2, 0, 0));
    const ex = extra(ph);
    for (const b of Object.keys(ARMS)) push(b, ex[b] ?? ARMS[b]);
    push("Spine1", ex.Spine1 ?? q(0, 0, 0));
    hips.push(0, 100 - Math.abs(Math.sin(ph)) * 3 * Math.abs(sw), 0);
  }
  for (const [b, v] of per) tracks.push(new THREE.QuaternionKeyframeTrack(`${N(b)}.quaternion`, times, v));
  tracks.push(new THREE.VectorKeyframeTrack(`${N("Hips")}.position`, times, hips));
  return new THREE.AnimationClip(name, dur, tracks);
};

const buildRig = () => {
  const bones = new Map<string, THREE.Bone>();
  for (const [name, parent, off] of RIG) {
    const b = new THREE.Bone();
    b.name = N(name);
    b.position.set(...off);
    bones.set(name, b);
    if (parent) bones.get(parent)!.add(b);
  }
  return bones;
};

const post = async (name: string, body: BodyInit) => {
  const r = await fetch(`/__assets/models/${name}`, { method: "POST", body });
  if (!r.ok) throw new Error(`save ${name}: ${r.status}`);
};

export const buildSyntheticOperator = async () => {
  // Character: capsules rigidly skinned to their bones.
  const bones = buildRig();
  const list = [...bones.values()];
  const root = new THREE.Group();
  root.name = "Armature";
  root.scale.setScalar(0.01);
  root.add(bones.get("Hips")!);
  root.updateMatrixWorld(true);
  const geos: THREE.BufferGeometry[] = [];
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  for (const [name, parent] of RIG) {
    if (!parent) continue;
    const b = bones.get(name)!;
    const pb = bones.get(parent)!;
    const a = pb.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInv);
    const c = b.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInv);
    const len = a.distanceTo(c);
    if (len < 1) continue;
    const r = /UpLeg|Spine|Hips/.test(parent) ? 9 : /Head|Neck/.test(name) ? 8 : 5;
    const g = new THREE.CapsuleGeometry(r, Math.max(0.1, len - r), 4, 10);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), c.clone().sub(a).normalize()));
    g.translate((a.x + c.x) / 2, (a.y + c.y) / 2, (a.z + c.z) / 2);
    const n = g.getAttribute("position").count;
    const bi = list.indexOf(pb);
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? bi : 0)), 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    geos.push(g.toNonIndexed());
  }
  const geo = mergeGeometries(geos, false)!;
  const mat = new THREE.MeshStandardMaterial({ name: "body", color: 0x3c4045, roughness: 0.8 });
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.name = "Body";
  root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(list));
  const scene = new THREE.Group();
  scene.name = "operator";
  scene.add(root);

  const clips = [
    clip("idle", 2.4, () => 0, (ph) => ({ Spine1: q(Math.sin(ph) * 0.02, 0, 0) })),
    clip("walk", 1.1, (ph) => Math.sin(ph) * 0.45),
    clip("walkBack", 1.1, (ph) => -Math.sin(ph) * 0.4),
    clip("strafeL", 1.0, (ph) => Math.sin(ph) * 0.3),
    clip("strafeR", 1.0, (ph) => Math.sin(ph) * 0.3),
    clip("run", 0.72, (ph) => Math.sin(ph) * 0.75),
    clip("sprint", 0.62, (ph) => Math.sin(ph) * 0.95, () => ({ RightArm: q(0.9, 1.1, -0.2), LeftArm: q(0.9, -1.0, 0.2) })),
    clip("crouchIdle", 2, () => 0.9),
    clip("crouchWalk", 1.2, (ph) => 0.9 + Math.sin(ph) * 0.3),
    clip("jump", 1.2, (ph) => 0.3 + Math.sin(ph / 2) * 0.4),
    clip("fire", 0.6, () => 0, () => ({ RightArm: q(0.1, 1.35, -0.2), LeftArm: q(0.1, -1.1, 0.2) })),
    clip("reload", 2.2, () => 0, (ph) => ({ LeftArm: q(0.9 + Math.sin(ph / 2) * 0.6, -0.4, 0.5), LeftForeArm: q(0, -1.6, 0) })),
    clip("death", 1.4, (ph) => Math.min(1, ph) * 0.4, (ph) => ({ Spine1: q(-Math.min(1, ph / 3) * 1.2, 0, 0) })),
  ];
  const exporter = new GLTFExporter();
  const charBuf = (await exporter.parseAsync(scene, { binary: true })) as ArrayBuffer;
  await post("operator-test.glb", new Blob([charBuf]));
  const skel = buildRig().get("Hips")!;
  const animRoot = new THREE.Group();
  animRoot.add(skel);
  const animBuf = (await exporter.parseAsync(animRoot, { binary: true, animations: clips })) as ArrayBuffer;
  await post("operator-test-anims.glb", new Blob([animBuf]));
  await post(
    "operators-test.json",
    JSON.stringify({
      version: 1,
      anims: "operator-test-anims.glb",
      animHipsY: 100,
      clips: Object.fromEntries(clips.map((c) => [c.name, c.duration])),
      characters: [{ file: "operator-test.glb", name: "test", hipsY: 100 }],
    }),
  );
  return { bytes: charBuf.byteLength + animBuf.byteLength, clips: clips.length };
};
