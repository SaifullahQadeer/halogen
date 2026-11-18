import * as THREE from "three";

export type FinishId = "factory" | "midnight" | "tan" | "olive" | "arctic" | "crimson" | "gold";

export interface FinishDef {
  id: FinishId;
  name: string;
  /** Swatch colour in the loadout UI and the paint colour on the gun. */
  color: string;
  /** How strongly the paint replaces the scanned albedo (0 = factory). */
  amount: number;
  roughness: number;
  metalness: number;
  /** Extra environment reflection (polished finishes). */
  shine: number;
}

export const FINISHES: FinishDef[] = [
  { id: "factory", name: "Factory", color: "#3a3d42", amount: 0, roughness: 0.5, metalness: 0.5, shine: 0 },
  { id: "midnight", name: "Midnight", color: "#24272d", amount: 0.85, roughness: 0.5, metalness: 0.55, shine: 0.1 },
  { id: "tan", name: "Desert Tan", color: "#c4b292", amount: 0.9, roughness: 0.72, metalness: 0.08, shine: 0 },
  { id: "olive", name: "OD Green", color: "#7d8463", amount: 0.9, roughness: 0.72, metalness: 0.08, shine: 0 },
  { id: "arctic", name: "Arctic", color: "#d5dadf", amount: 0.88, roughness: 0.62, metalness: 0.05, shine: 0 },
  { id: "crimson", name: "Crimson", color: "#8a2c36", amount: 0.85, roughness: 0.42, metalness: 0.3, shine: 0.25 },
  { id: "gold", name: "Gold", color: "#f2d98c", amount: 1, roughness: 0.3, metalness: 1, shine: 0.75 },
];

export const finishDef = (id: string | undefined): FinishDef => FINISHES.find((f) => f.id === id) ?? FINISHES[0];

/** Uniforms shared by every material of one weapon's first-person model. */
export interface FinishUniforms {
  uFinishColor: { value: THREE.Color };
  uFinishAmt: { value: number };
  uFinishRough: { value: number };
  uFinishMetal: { value: number };
  uFinishShine: { value: number };
}

export const finishUniforms = (): FinishUniforms => ({
  uFinishColor: { value: new THREE.Color(0x000000) },
  uFinishAmt: { value: 0 },
  uFinishRough: { value: 0.5 },
  uFinishMetal: { value: 0.5 },
  uFinishShine: { value: 0 },
});

export const setFinish = (u: FinishUniforms, id: string | undefined) => {
  const f = finishDef(id);
  // The swatch is sRGB; the shader works in linear.
  u.uFinishColor.value.set(f.color).convertSRGBToLinear();
  u.uFinishAmt.value = f.amount;
  u.uFinishRough.value = f.roughness;
  u.uFinishMetal.value = f.metalness;
  u.uFinishShine.value = f.shine;
};

/**
 * Scanned-gun shader patch: tame the open-sky reflections (polished steel read
 * as chrome) and repaint the albedo with a finish colour while keeping the
 * scan's light/dark detail. One program for every finish (uniform-driven), so
 * switching finishes never recompiles a shader.
 */
export const patchGunMaterial = (mat: THREE.MeshStandardMaterial, u: FinishUniforms) => {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 uFinishColor;\nuniform float uFinishAmt;\nuniform float uFinishRough;\nuniform float uFinishMetal;\nuniform float uFinishShine;",
      )
      // Cerakote-style paint: applied after the scan's metalness is known, so bare steel
      // (barrel, bolt, pins: high metalness in the scan) keeps most of its own finish,
      // and the paint keeps the scan's wear and shading detail. Gold plates everything.
      .replace(
        "#include <metalnessmap_fragment>",
        [
          "#include <metalnessmap_fragment>",
          "{",
          "  float fl = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));",
          "  float steel = smoothstep(0.6, 0.98, metalnessFactor) * (1.0 - step(0.5, uFinishShine));",
          "  float a = uFinishAmt * (1.0 - 0.28 * steel);",
          "  vec3 paint = uFinishColor * clamp(0.98 + 1.6 * fl, 0.78, 1.4);",
          "  diffuseColor.rgb = mix(diffuseColor.rgb, paint, a);",
          "  metalnessFactor = mix(metalnessFactor, uFinishMetal, a);",
          "  roughnessFactor = mix(roughnessFactor, uFinishRough, a);",
          "}",
        ].join("\n"),
      )
      .replace("#include <lights_fragment_maps>", "#include <lights_fragment_maps>\nradiance *= mix(0.35, 0.9, uFinishShine);");
  };
  mat.customProgramCacheKey = () => "hal-gun-2";
};
