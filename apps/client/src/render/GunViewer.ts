import * as THREE from "three";
import type { WeaponId } from "@halogen/shared";
import { buildWeapon } from "./WeaponModels";

/**
 * Live 3D showcase of one gun for the Loadout page: its own small WebGL canvas (the game
 * renderer is not running in the menu), a slow sway while idle, drag to turn, wheel to zoom.
 * It uses the same first-person models as the game, so finishes and scans match what you carry.
 * Only exists while the Loadout page is open (`dispose` stops its loop and frees the context).
 */
export class GunViewer {
  readonly el: HTMLDivElement;
  private readonly canvas = document.createElement("canvas");
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(28, 1, 0.05, 20);
  private readonly pivot = new THREE.Group();
  private readonly models = new Map<WeaponId, { root: THREE.Object3D; size: THREE.Vector3 }>();
  private current: WeaponId | null = null;
  private fit = 1;
  /** User-controlled turn (radians) on top of the idle sway. */
  private yaw = 0.45;
  private pitch = 0.1;
  private zoom = 1;
  private idleSince = 0;
  private dragging = false;
  private raf = 0;
  private disposed = false;
  private readonly ro: ResizeObserver;
  private readonly t0 = performance.now();

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "gun-viewer";
    this.canvas.className = "gun-viewer-canvas";
    this.el.append(this.canvas);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.scene.add(new THREE.HemisphereLight(0xe8eef8, 0x40362c, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 2.8);
    key.position.set(2, 3, 2);
    const rim = new THREE.DirectionalLight(0xffd9a0, 1.8);
    rim.position.set(-2.5, 1.2, -3);
    const fill = new THREE.DirectionalLight(0xa8c4ff, 0.8);
    fill.position.set(-2, -1, 2);
    this.scene.add(key, rim, fill, this.pivot);
    this.camera.position.set(0, 0, 3);

    this.canvas.addEventListener("pointerdown", this.onDown);
    this.canvas.addEventListener("pointermove", this.onMove);
    this.canvas.addEventListener("pointerup", this.onUp);
    this.canvas.addEventListener("pointercancel", this.onUp);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("dblclick", () => this.reset());
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.el);
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Show a weapon (built once, then cached). */
  show(id: WeaponId) {
    if (this.current === id) return;
    this.current = id;
    for (const c of [...this.pivot.children]) this.pivot.remove(c);
    let m = this.models.get(id);
    if (!m) {
      const root = buildWeapon(id).root;
      root.visible = true;
      // Centre the model on its bounding box so it turns about its middle.
      const box = new THREE.Box3().setFromObject(root);
      const centre = box.getCenter(new THREE.Vector3());
      const holder = new THREE.Group();
      root.position.sub(centre);
      holder.add(root);
      m = { root: holder, size: box.getSize(new THREE.Vector3()) };
      this.models.set(id, m);
    }
    this.pivot.add(m.root);
    this.refit();
    this.reset();
  }

  reset() {
    this.yaw = 0.45;
    this.pitch = 0.1;
    this.zoom = 1;
    this.idleSince = 0;
  }

  /** Distance so the whole gun fits side-on, whatever the panel's shape. */
  private refit() {
    const m = this.current ? this.models.get(this.current) : null;
    if (!m) return;
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(0.3, this.camera.aspect);
    const tanV = Math.tan(vfov / 2);
    const length = Math.max(m.size.z, m.size.x);
    const fitW = length / 2 / (tanV * aspect);
    const fitH = m.size.y / 2 / tanV;
    // Side-on it fills the panel; turned end-on it only gets smaller, so no extra margin is needed.
    this.fit = Math.max(fitW, fitH) * 1.12 + Math.min(m.size.x, m.size.z) * 0.5;
  }

  private resize() {
    const w = this.el.clientWidth,
      h = this.el.clientHeight;
    if (w < 2 || h < 2) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.refit();
  }

  private lastX = 0;
  private lastY = 0;
  private onDown = (e: PointerEvent) => {
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer (tests): dragging still works without capture */
    }
    this.el.classList.add("grabbing");
  };
  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    this.yaw += (e.clientX - this.lastX) * 0.012;
    this.pitch = THREE.MathUtils.clamp(this.pitch + (e.clientY - this.lastY) * 0.008, -0.9, 0.9);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };
  private onUp = () => {
    this.dragging = false;
    this.idleSince = (performance.now() - this.t0) / 1000;
    this.el.classList.remove("grabbing");
  };
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.zoom = THREE.MathUtils.clamp(this.zoom * (e.deltaY > 0 ? 1.08 : 0.92), 0.45, 1.6);
  };

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden || !this.current || this.el.clientWidth < 2) return;
    const t = (performance.now() - this.t0) / 1000;
    // Idle: a slow sway around the current angle (not a full spin: the side stays presentable).
    const idle = !this.dragging && t - this.idleSince > 2;
    const sway = idle ? Math.sin(t * 0.55) * 0.35 : 0;
    // The model's right side (+X) faces the camera and the muzzle (-Z) points to screen right; yaw turns it from there.
    this.pivot.rotation.set(this.pitch, this.yaw + sway - Math.PI / 2, 0, "YXZ");
    this.camera.position.set(0, 0, this.fit * this.zoom);
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.el.remove();
  }
}
