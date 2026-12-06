import * as THREE from "three";
import { TEAM_COLORS, type ObjectiveSnapshot } from "@halogen/shared";
import { FX_LAYER } from "./GameRenderer";

/** Radius of a control point on the floor (the sim's capture radius). */
const POINT_R = 4.5;
const NEUTRAL = 0xaab0b8;
const FOE_TAG = 0xff4b55;

interface View {
  group: THREE.Group;
  kind: ObjectiveSnapshot["kind"];
  /** Tinted by team / progress each frame. */
  tint: THREE.MeshBasicMaterial[];
  spin?: THREE.Mesh;
  disc?: THREE.Mesh;
  column?: THREE.Mesh;
  ring?: THREE.Mesh;
  cloth?: THREE.Mesh;
}

const basic = (opacity: number, side: THREE.Side = THREE.FrontSide) =>
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity, depthWrite: false, side, toneMapped: false, fog: false });

const letterSprite = (text: string) => {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.font = "bold 92px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.lineWidth = 10;
  g.strokeStyle = "rgba(0,0,0,0.75)";
  g.strokeText(text, 64, 70);
  g.fillStyle = "#fff";
  g.fillText(text, 64, 70);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, toneMapped: false, fog: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(1.8, 1.8, 1);
  s.layers.set(FX_LAYER);
  return s;
};

/**
 * The world side of the objective modes: a translucent pyramid on every tag (kill confirmed), a ring,
 * disc and light column on every control point (domination), a pole and flag with a base ring on every
 * flag (capture the flag). Meshes are built once per objective and tinted each frame; all unlit and in
 * the effects layer (constant transparency, outside the depth pre-pass).
 */
export class ObjectiveView {
  private readonly views = new Map<number, View>();
  private readonly root = new THREE.Group();
  private t = 0;

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = "objectives";
    scene.add(this.root);
  }

  private build(o: ObjectiveSnapshot): View {
    const group = new THREE.Group();
    const tint: THREE.MeshBasicMaterial[] = [];
    const part = <T extends THREE.Mesh>(m: T) => {
      m.layers.set(FX_LAYER);
      group.add(m);
      tint.push(m.material as THREE.MeshBasicMaterial);
      return m;
    };
    const view: View = { group, kind: o.kind, tint };
    if (o.kind === "tag") {
      const pyramid = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.8, 4), basic(0.75));
      pyramid.position.y = 1.0;
      view.spin = part(pyramid);
      part(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 7, 6, 1, true), basic(0.22))).position.y = 3.5;
      view.ring = part(new THREE.Mesh(new THREE.RingGeometry(0.6, 0.8, 32).rotateX(-Math.PI / 2), basic(0.7)));
      view.ring.position.y = 0.05;
    } else if (o.kind === "point") {
      view.ring = part(new THREE.Mesh(new THREE.RingGeometry(POINT_R - 0.3, POINT_R, 64).rotateX(-Math.PI / 2), basic(0.9)));
      view.ring.position.y = 0.06;
      view.disc = part(new THREE.Mesh(new THREE.CircleGeometry(POINT_R - 0.3, 48).rotateX(-Math.PI / 2), basic(0.16)));
      view.disc.position.y = 0.05;
      view.column = part(new THREE.Mesh(new THREE.CylinderGeometry(POINT_R - 0.2, POINT_R - 0.2, 6, 48, 1, true), basic(0.1, THREE.DoubleSide)));
      view.column.position.y = 3;
      const label = letterSprite(o.label || "?");
      label.position.y = 4.4;
      group.add(label);
    } else {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.8, 8), basic(1));
      pole.position.y = 1.4;
      part(pole);
      const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.65), basic(1, THREE.DoubleSide));
      cloth.position.set(0.58, 2.45, 0);
      view.cloth = part(cloth);
      view.ring = part(new THREE.Mesh(new THREE.RingGeometry(1.1, 1.4, 40).rotateX(-Math.PI / 2), basic(0.8)));
      view.ring.position.y = 0.06;
    }
    this.root.add(group);
    return view;
  }

  /** Colour of an objective for the viewer: teams show in their own colours, free-for-all tags in red. */
  private colorOf(o: ObjectiveSnapshot): number {
    if (o.kind === "tag") return o.team >= 0 ? TEAM_COLORS[o.team] : FOE_TAG;
    if (o.kind === "flag") return TEAM_COLORS[o.team] ?? NEUTRAL;
    return o.team < 0 ? NEUTRAL : TEAM_COLORS[o.team];
  }

  update(dt: number, objectives: readonly ObjectiveSnapshot[]) {
    this.t += dt;
    const live = new Set<number>();
    for (const o of objectives) {
      live.add(o.id);
      let v = this.views.get(o.id);
      if (!v) {
        v = this.build(o);
        this.views.set(o.id, v);
      }
      v.group.position.set(o.x, o.y, o.z);
      const color = new THREE.Color(this.colorOf(o));
      if (o.kind === "point") {
        // Grey until a side starts taking it, then fading to that side's colour; fully held is solid.
        const c = new THREE.Color(NEUTRAL).lerp(color, o.team < 0 ? 0 : 0.25 + 0.75 * o.progress);
        for (const m of v.tint) m.color.copy(c);
        (v.ring!.material as THREE.MeshBasicMaterial).opacity = o.held ? 1 : 0.7;
        (v.disc!.material as THREE.MeshBasicMaterial).opacity = 0.08 + 0.2 * o.progress;
        (v.column!.material as THREE.MeshBasicMaterial).opacity = 0.05 + 0.12 * o.progress;
      } else if (o.kind === "tag") {
        for (const m of v.tint) m.color.copy(color);
        v.spin!.rotation.y = this.t * 2.2;
        v.spin!.position.y = 1.0 + Math.sin(this.t * 2.6 + o.id) * 0.12;
        // A tag fades as it runs out.
        (v.spin!.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.45 * o.progress;
      } else {
        for (const m of v.tint) m.color.copy(color);
        // A flag lying away from its base or carried waves a little; at base it shows its ring.
        v.cloth!.rotation.y = Math.sin(this.t * 3 + o.id) * 0.25;
        v.ring!.visible = !o.held;
      }
    }
    for (const [id, v] of this.views) {
      if (live.has(id)) continue;
      this.disposeView(v);
      this.views.delete(id);
    }
  }

  private disposeView(v: View) {
    v.group.removeFromParent();
    v.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = (m as THREE.Mesh).material as THREE.Material | undefined;
      if (mat) {
        (mat as THREE.SpriteMaterial).map?.dispose?.();
        mat.dispose();
      }
    });
  }

  clear() {
    for (const v of this.views.values()) this.disposeView(v);
    this.views.clear();
  }

  dispose() {
    this.clear();
    this.root.removeFromParent();
  }
}
