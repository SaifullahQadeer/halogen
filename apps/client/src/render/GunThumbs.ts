import * as THREE from "three";
import type { WeaponId } from "@halogen/shared";
import { GunLibrary } from "./GunAssets";

/**
 * Side-view pictures of the scanned guns for the Loadout cards, rendered once
 * (per finish) with a small throwaway WebGL context so the game renderer's
 * state and render targets are never touched. Returns data URLs.
 */
const cache = new Map<string, string>();
let pending: Promise<void> = Promise.resolve();

export const gunThumb = (id: WeaponId, finish = "factory"): Promise<string | null> => {
  const key = `${id}:${finish}`;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const gun = GunLibrary.guns.get(id);
  if (!gun) return Promise.resolve(null);
  // One render at a time (they share the throwaway context).
  const job = pending.then(() => {
    if (cache.has(key)) return;
    const W = 480,
      H = 220;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    r.setPixelRatio(1);
    r.setSize(W, H, false);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.15;
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xe8eef8, 0x40362c, 1.6));
    const key1 = new THREE.DirectionalLight(0xffffff, 2.6);
    key1.position.set(2, 3, 1.5);
    const rim = new THREE.DirectionalLight(0xffd9a0, 1.4);
    rim.position.set(-2, 1, -3);
    scene.add(key1, rim);
    const model = gun.fp.clone(true);
    scene.add(model);
    // Fit the side view: camera on +X looking at the gun (muzzle −Z ends up on the right).
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const aspect = W / H;
    const half = Math.max(size.z / 2 / aspect, size.y / 2) * 1.12;
    const cam = new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, 0.01, 20);
    cam.position.set(center.x + 3, center.y + 0.04, center.z);
    cam.lookAt(center);
    r.render(scene, cam);
    cache.set(key, canvas.toDataURL("image/png"));
    scene.remove(model);
    r.dispose();
    r.forceContextLoss();
  });
  pending = job.catch(() => undefined);
  return job.then(() => cache.get(key) ?? null).catch(() => null);
};
