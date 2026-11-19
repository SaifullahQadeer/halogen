import type * as THREE from "three";
import type { PlayerSnapshot } from "@halogen/shared";
import { AvatarView } from "./AvatarView";
import { OperatorLibrary, RiggedAvatar } from "./RiggedAvatar";

/** What the game needs from a third-person operator, rigged or procedural. */
export interface Combatant {
  readonly root: THREE.Group;
  readonly muzzleWorld: THREE.Vector3;
  update(p: PlayerSnapshot, pos: THREE.Vector3, yaw: number, pitch: number, dt: number): void;
  onShot(): void;
  /** A bullet landed: flinch away from (fromX, fromZ); `lethal` knocks the body back as it falls. */
  onHit?(fromX: number, fromZ: number, amount: number, headshot: boolean, lethal: boolean): void;
  /** Team identification rim (rigged operators; absent on the procedural fallback). */
  setHighlight?(color: number, strength: number): void;
  dispose(): void;
}

/**
 * Rigged operator when the models are installed and animated, procedural
 * operator otherwise. `posed`: a standing display (the lobby) may use a rigged
 * model that has no animation clips yet.
 */
export const createCombatant = (id: string, color: number, posed = false): Combatant => {
  const lib = OperatorLibrary.current;
  // `posed` (the lobby close-up) gets the full-detail model; matches use the light LOD.
  return lib && lib.variants.length ? new RiggedAvatar(id, color, lib, posed) : new AvatarView(id, color);
};
