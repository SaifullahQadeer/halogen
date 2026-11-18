import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { TREE_ATLAS } from "../render/Trees";

/**
 * Tree impostor baker (dev only, /tools/trees.html). Loads each scanned fir
 * (Poly Haven fir_tree_01, CC0, split per tree by split-gltf.py), renders it
 * orthographically from VIEWS azimuths into two opaque atlases:
 *   fir_atlas_albedo.webp  colour (background = foliage colour, so mips don't fringe)
 *   fir_atlas_nm.webp      R,G = view-space normal x,y; B = coverage mask
 * and writes fir_atlas.json with each tree's frame size in metres.
 */
const { views: VIEWS, cellW: CW, cellH: CH } = TREE_ATLAS;
const TREES = ["fir_tree_01_a", "fir_tree_01_b", "fir_tree_01_c"];
const log = (s: string) => ((document.getElementById("log") as HTMLElement).textContent += s + "\n");

const normalMat = (src: THREE.MeshStandardMaterial) =>
  new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { map: { value: src.map }, useMap: { value: src.map ? 1 : 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec2 vUv;
      void main() { vUv = uv; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map; uniform float useMap;
      varying vec3 vN; varying vec2 vUv;
      void main() {
        if (useMap > 0.5 && texture2D(map, vUv).a < 0.5) discard;
        vec3 n = normalize(vN);
        if (!gl_FrontFacing) n = -n;
        if (n.z < 0.0) n = -n; // needles: face the viewer
        gl_FragColor = vec4(n.xy * 0.5 + 0.5, 1.0, 1.0);
      }`,
  });

const albedoSnaps: HTMLCanvasElement[] = [];

const bake = async () => {
  const W = CW * VIEWS,
    H = CH * TREES.length;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  document.body.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = false;
  const loader = new GLTFLoader();
  const frames: { w: number; h: number }[] = [];
  const passes: ("albedo" | "nm")[] = ["albedo", "nm"];
  const scenes: THREE.Scene[] = [];
  for (const [row, id] of TREES.entries()) {
    log(`loading ${id}…`);
    const gltf = await loader.loadAsync(`/__assets/polyhaven/fir_tree_01/${id}.gltf`);
    const tree = gltf.scene;
    const box = new THREE.Box3().setFromObject(tree);
    const c = box.getCenter(new THREE.Vector3());
    tree.position.set(-c.x, -box.min.y, -c.z);
    let r = 0;
    tree.updateMatrixWorld(true);
    tree.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const p = m.geometry.getAttribute("position");
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i += 7) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        r = Math.max(r, Math.hypot(v.x, v.z));
      }
    });
    const h = box.max.y - box.min.y;
    const fh = Math.max(h * 1.01, ((2 * r * 1.02) / CW) * CH);
    const fw = (fh / CH) * CW;
    frames.push({ w: +fw.toFixed(3), h: +fh.toFixed(3) });
    log(`${id}: ${h.toFixed(1)} m tall, radius ${r.toFixed(1)} m, frame ${fw.toFixed(1)} × ${fh.toFixed(1)} m`);
    scenes.push(new THREE.Scene().add(tree) as THREE.Scene);
    const cam = new THREE.OrthographicCamera(-fw / 2, fw / 2, fh, 0, 0.1, 200);
    const originals = new Map<THREE.Mesh, THREE.Material>();
    tree.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) originals.set(m, m.material as THREE.Material);
    });
    for (const pass of passes) {
      for (const [m, src] of originals) {
        const s = src as THREE.MeshStandardMaterial;
        m.material =
          pass === "albedo"
            ? new THREE.MeshBasicMaterial({ map: s.map, color: s.color, alphaTest: s.map ? 0.5 : 0, side: THREE.DoubleSide })
            : normalMat(s);
      }
      for (let v = 0; v < VIEWS; v++) {
        const a = (v / VIEWS) * Math.PI * 2;
        cam.position.set(Math.sin(a) * 60, 0, Math.cos(a) * 60);
        cam.lookAt(0, 0, 0);
        cam.updateMatrixWorld();
        // Viewport origin is bottom-left; row 0 is the top of the atlas image.
        const x = v * CW,
          y = H - (row + 1) * CH;
        renderer.setViewport(x, y, CW, CH);
        renderer.setScissor(x, y, CW, CH);
        renderer.setScissorTest(true);
        const scene = scenes[row];
        scene.background = null;
        renderer.setClearColor(pass === "albedo" ? 0x2a3522 : 0x808000, 1);
        renderer.clear();
        renderer.render(scene, cam);
      }
      // Keep this tree's colour cells: its normal pass overwrites them on the live canvas.
      if (pass === "albedo") {
        const snap = document.createElement("canvas");
        snap.width = W;
        snap.height = H;
        snap.getContext("2d")!.drawImage(canvas, 0, 0);
        albedoSnaps.push(snap);
      }
    }
    // Free the tree before loading the next (hundreds of MB each).
    tree.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry.dispose();
      for (const mm of [m.material as THREE.Material, originals.get(m)!]) mm.dispose();
    });
    renderer.renderLists.dispose();
  }
  // The live canvas now holds every tree's last pass (nm); the albedo cells were
  // copied per tree before the nm pass overwrote them.
  const albedo = document.createElement("canvas");
  albedo.width = W;
  albedo.height = H;
  const actx = albedo.getContext("2d")!;
  for (const [row, snap] of albedoSnaps.entries()) actx.drawImage(snap, 0, row * CH, W, CH, 0, row * CH, W, CH);
  const post = async (name: string, c: HTMLCanvasElement) => {
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/webp", 0.9));
    await fetch(`/__assets/textures/${name}`, { method: "POST", body: blob });
    log(`${name}: ${(blob.size / 1024).toFixed(0)} KB`);
  };
  await post("fir_atlas_albedo.webp", albedo);
  await post("fir_atlas_nm.webp", canvas);
  await fetch("/__assets/models/fir_atlas.json", { method: "POST", body: JSON.stringify({ views: VIEWS, frames }) });
  log("fir_atlas.json written. Done.");
};

document.getElementById("bake")!.addEventListener("click", () => bake().catch((e) => log(String(e?.stack ?? e))));
(window as unknown as { bakeTrees: () => Promise<void> }).bakeTrees = bake;
