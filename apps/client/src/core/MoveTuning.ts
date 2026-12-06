import { MOVE, MOVE_DEFAULTS } from "@halogen/shared";

/**
 * Live movement tuning (pause menu › Movement tuning): writes the shared MOVE values the
 * simulation reads every tick. Offline only: online the server runs the shipped values, so
 * `apply(true)` puts the defaults back (client prediction must match the server).
 * Tuned values are kept in localStorage until they are copied into constants.ts.
 */
export type MoveKey = keyof typeof MOVE;

export interface TunableDef {
  key: MoveKey;
  label: string;
  min: number;
  max: number;
  step: number;
  digits: number;
}

export const TUNABLES: { title: string; rows: TunableDef[] }[] = [
  {
    title: "Speed",
    rows: [
      { key: "walkSpeed", label: "Run Speed (m/s)", min: 3, max: 14, step: 0.1, digits: 1 },
      { key: "crouchSpeed", label: "Crouch Speed (m/s)", min: 1, max: 8, step: 0.1, digits: 1 },
      { key: "adsSpeed", label: "Aiming Speed (m/s)", min: 1, max: 10, step: 0.1, digits: 1 },
    ],
  },
  {
    title: "Feel",
    rows: [
      { key: "groundAccel", label: "Acceleration", min: 20, max: 300, step: 5, digits: 0 },
      { key: "friction", label: "Friction (stopping)", min: 2, max: 20, step: 0.5, digits: 1 },
      { key: "airAccel", label: "Air Control", min: 0, max: 60, step: 1, digits: 0 },
    ],
  },
  {
    title: "Jump",
    rows: [
      { key: "jumpVelocity", label: "Jump Power (m/s)", min: 3, max: 14, step: 0.1, digits: 1 },
      { key: "gravity", label: "Gravity (m/s²)", min: 8, max: 45, step: 0.5, digits: 1 },
    ],
  },
  {
    title: "Slide",
    rows: [
      { key: "slideSpeed", label: "Slide Speed (m/s)", min: 6, max: 30, step: 0.5, digits: 1 },
      { key: "slideDuration", label: "Slide Time (s)", min: 0.2, max: 2, step: 0.05, digits: 2 },
      { key: "slideFriction", label: "Slide Friction", min: 0, max: 8, step: 0.1, digits: 1 },
      { key: "slideCooldown", label: "Slide Cooldown (s)", min: 0, max: 3, step: 0.05, digits: 2 },
    ],
  },
];

const STORE = "halogen.moveTuning.v1";
const KEYS = TUNABLES.flatMap((g) => g.rows.map((r) => r.key));

interface Stored {
  values: Partial<Record<MoveKey, number>>;
  showSpeed: boolean;
}

const read = (): Stored => {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? "null") as Stored | null;
    if (s && typeof s === "object") return { values: s.values ?? {}, showSpeed: !!s.showSpeed };
  } catch {
    /* unreadable: start clean */
  }
  return { values: {}, showSpeed: false };
};

let state = read();
let online = false;

const write = () => {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {
    /* storage unavailable: values last for this visit */
  }
};

/**
 * Top ground speed is capped at groundAccel / friction (× wish/walk while sprinting): keep the
 * acceleration above what the chosen run speed needs, or the speed would never be reached.
 */
const keepReachable = () => {
  const need = Math.max(MOVE.walkSpeed, MOVE.sprintSpeed) * MOVE.friction * 1.05;
  if (MOVE.groundAccel < need) MOVE.groundAccel = Math.ceil(need);
};

export const MoveTuning = {
  /** Put the tuned values (offline) or the shipped ones (online) into MOVE. */
  apply(isOnline: boolean) {
    online = isOnline;
    Object.assign(MOVE, MOVE_DEFAULTS);
    if (isOnline) return;
    for (const k of KEYS) {
      const v = state.values[k];
      if (typeof v === "number" && Number.isFinite(v)) MOVE[k] = v;
    }
    // Running is full speed: sprint (bots) stays just above it, as in the shipped values.
    MOVE.sprintSpeed = MOVE.walkSpeed + (MOVE_DEFAULTS.sprintSpeed - MOVE_DEFAULTS.walkSpeed);
    keepReachable();
  },
  get online() {
    return online;
  },
  set(key: MoveKey, v: number) {
    state.values[key] = v;
    write();
    if (!online) this.apply(false);
  },
  /** Back to the shipped values. */
  reset() {
    state.values = {};
    write();
    if (!online) this.apply(false);
  },
  get showSpeed() {
    return state.showSpeed;
  },
  set showSpeed(v: boolean) {
    state.showSpeed = v;
    write();
  },
  /** The values in use, as a block to paste into MOVE in packages/shared/src/constants.ts. */
  snippet() {
    return KEYS.map((k) => `  ${k}: ${+MOVE[k].toFixed(3)},`).join("\n") + `\n  sprintSpeed: ${+MOVE.sprintSpeed.toFixed(3)},`;
  },
};
