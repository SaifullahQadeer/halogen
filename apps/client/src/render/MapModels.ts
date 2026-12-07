import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MAPS } from "@halogen/shared";

/**
 * Visual models of the mesh maps (MapDef.model), loaded once during the loading screen. Each is turned
 * +90 degrees about Y like its collision data (scripts/build-mesh-maps.py) and drawn with matte materials
 * and crisp, anisotropically filtered textures.
 */
export class MapModels {
  private static models = new Map<string, THREE.Group>();

  static get(url: string) {
    return this.models.get(url) ?? null;
  }

  /** Load the models of the given maps' files (default: every map's). Each is fetched once. */
  static async load(only?: (string | undefined)[]) {
    const loader = new GLTFLoader();
    const urls = [...new Set((only ?? Object.values(MAPS).map((m) => m.model)).filter((u): u is string => !!u))];
    await Promise.all(
      urls.map(async (url) => {
        if (this.models.has(url)) return;
        try {
          const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}${url}`);
          const json = gltf.parser.json as { materials?: { name?: string; extensions?: Record<string, { diffuseTexture?: { index: number } }> }[] };
          // Spec-gloss materials (older exports): three.js no longer reads them, so take their colour texture.
          const specGloss = new Map<string, THREE.Texture>();
          for (const [i, m] of (json.materials ?? []).entries()) {
            const t = m.extensions?.KHR_materials_pbrSpecularGlossiness?.diffuseTexture?.index;
            if (t === undefined) continue;
            const tex = (await gltf.parser.getDependency("texture", t)) as THREE.Texture;
            specGloss.set(m.name ?? String(i), tex);
          }
          const made = new Map<THREE.Material, THREE.MeshStandardMaterial>();
          gltf.scene.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            const src = mesh.material as THREE.MeshStandardMaterial;
            let mat = made.get(src);
            if (!mat) {
              const map = specGloss.get(src.name) ?? src.map;
              if (map) {
                map.colorSpace = THREE.SRGBColorSpace;
                map.anisotropy = 8;
              }
              mat = new THREE.MeshStandardMaterial({ map, color: map ? 0xffffff : src.color, roughness: 0.92, metalness: 0, side: src.side });
              made.set(src, mat);
            }
            mesh.material = mat;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          });
          const group = new THREE.Group();
          group.rotation.y = Math.PI / 2;
          group.add(gltf.scene);
          this.models.set(url, group);
        } catch (e) {
          console.warn("map model:", url, e);
        }
      }),
    );
  }
}
