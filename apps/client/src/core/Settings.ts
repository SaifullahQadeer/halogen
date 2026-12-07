import { DEFAULT_LOADOUT, DEFAULT_MATCH, isValidLoadout, ROOM_LIMITS, WEAPONS, type CreateRoomOptions, type Loadout, type MatchSettings, type WeaponId } from "@halogen/shared";

export type Action =
  | "forward"
  | "back"
  | "left"
  | "right"
  | "jump"
  | "crouch"
  | "sprint"
  | "fire"
  | "ads"
  | "reload"
  | "fireMode"
  | "scoreboard"
  | "view";

export const ACTION_LABELS: Record<Action, string> = {
  forward: "Move forward",
  back: "Move back",
  left: "Strafe left",
  right: "Strafe right",
  jump: "Jump",
  crouch: "Crouch / slide",
  sprint: "Slide (dash)",
  view: "Switch camera (1st / 3rd person)",
  fire: "Fire",
  ads: "Aim down sights",
  reload: "Reload",
  fireMode: "Fire mode (auto / burst / semi)",
  scoreboard: "Scoreboard",
};

export const DEFAULT_BINDINGS: Record<Action, string> = {
  forward: "KeyW",
  back: "KeyS",
  left: "KeyA",
  right: "KeyD",
  jump: "Space",
  crouch: "KeyC",
  sprint: "ShiftLeft",
  view: "KeyV",
  fire: "Mouse0",
  ads: "Mouse2",
  reload: "KeyR",
  fireMode: "KeyB",
  scoreboard: "Tab",
};

export type Quality = "low" | "medium" | "high";
export type CrosshairStyle = "cross" | "dot" | "circle";

export interface SettingsData {
  version: number;
  playerName: string;
  nameSet: boolean;
  sensitivity: number;
  /** Vertical look speed relative to horizontal (1 = same). */
  sensitivityY: number;
  adsSensitivity: number;
  invertY: boolean;
  fov: number;
  toggleCrouch: boolean;
  toggleAds: boolean;
  toggleSprint: boolean;
  viewBob: boolean;
  /** Stylised painted art (default) instead of photo-scanned materials. Applies on reload. */
  paintedStyle: boolean;
  /** Floating damage numbers on hits. */
  damageNumbers: boolean;
  /** Other players' tracer rounds (off by default). */
  tracers: boolean;
  showFps: boolean;
  /** Over-the-shoulder camera showing your operator (V switches). */
  thirdPerson: boolean;
  /** Radar in the top-left corner while playing. */
  minimap: boolean;
  /** Radar turns with you (forward = up); off = north up. */
  minimapRotate: boolean;
  /** Mouse aim assist: slows the crosshair over an enemy (0 off, 1 low, 2 medium). */
  aimAssist: number;
  /** Controller: look speed multiplier (1 = default). */
  padSensitivity: number;
  /** Controller: stick dead zone (fraction of full travel). */
  padDeadzone: number;
  /** Controller: vertical look speed (1 = default). */
  padSensitivityY: number;
  /** Controller: look speed while aiming down sights. */
  padAdsSensitivity: number;
  padInvertY: boolean;
  /** Read controllers at all. */
  padEnabled: boolean;
  /** Pointer lock asks for raw (unaccelerated) mouse movement. */
  rawInput: boolean;
  /** Anti-aliasing of the quality preset (MSAA on High, FXAA on Balanced). */
  antiAliasing: boolean;
  /** Paint finish per weapon (FinishId, see render/GunFinish.ts). */
  gunFinish: Record<string, string>;
  crosshair: {
    style: CrosshairStyle;
    color: string;
    size: number;
    gap: number;
    thickness: number;
    dot: boolean;
    /** Kept for old saves; the outline shows when outlineThickness > 0. */
    outline: boolean;
    dynamic: boolean;
    /** 0-255. */
    alpha: number;
    outlineThickness: number;
    /** 0-255. */
    outlineAlpha: number;
  };
  quality: Quality;
  /** True until the player picks a preset; the app then chooses one from the GPU. */
  qualityAuto: boolean;
  /** Maximum render scale; dynamic resolution may go lower to hold 60 fps. */
  renderScale: number;
  dynamicResolution: boolean;
  masterVolume: number;
  sfxVolume: number;
  ambienceVolume: number;
  bindings: Record<Action, string>;
  loadout: Loadout;
  /** Gun the lobby operator holds on the home screen ("" = the equipped primary). */
  lobbyGun: WeaponId | "";
  match: MatchSettings;
  /** Game server URL ("" = same host as the page, port 2567). */
  serverUrl: string;
  /** Last options used to create an online arena. */
  online: CreateRoomOptions;
  /** Show ping / packet stats while playing online. */
  showNetStats: boolean;
}

export const DEFAULT_SETTINGS: SettingsData = {
  version: 17,
  playerName: "Operator",
  /** The player has chosen a name (asked once on the first visit). */
  nameSet: false,
  sensitivity: 3.5,
  sensitivityY: 1.0,
  adsSensitivity: 0.85,
  invertY: false,
  fov: 100,
  toggleCrouch: false,
  toggleAds: false,
  toggleSprint: false,
  viewBob: true,
  paintedStyle: true,
  damageNumbers: true,
  tracers: false,
  showFps: false,
  thirdPerson: false,
  minimap: true,
  minimapRotate: true,
  aimAssist: 0,
  padSensitivity: 1,
  padDeadzone: 0.15,
  padSensitivityY: 1,
  padAdsSensitivity: 0.7,
  padInvertY: false,
  padEnabled: true,
  rawInput: true,
  antiAliasing: true,
  gunFinish: { vanta: "factory", breaker: "factory", lance: "factory", hornet: "factory", mp40: "factory" },
  crosshair: { style: "cross", color: "#ffffff", size: 7, gap: 5, thickness: 2, dot: true, outline: true, dynamic: true, alpha: 255, outlineThickness: 1, outlineAlpha: 166 },
  quality: "high",
  qualityAuto: true,
  renderScale: 1,
  // Off by default (the user's choice: a fixed, sharp resolution). If a machine can't hold
  // 45 fps, ClientGame.guardFrameRate steps the preset down, and only at Performance turns this on.
  dynamicResolution: false,
  masterVolume: 0.8,
  sfxVolume: 0.7,
  ambienceVolume: 0.5,
  bindings: { ...DEFAULT_BINDINGS },
  loadout: { ...DEFAULT_LOADOUT },
  lobbyGun: "",
  match: { ...DEFAULT_MATCH },
  serverUrl: "",
  online: {
    roomName: "",
    mapId: "arena",
    maxHumans: ROOM_LIMITS.defaultHumans,
    killLimit: 25,
    timeLimit: 480,
  },
  showNetStats: false,
};

const STORAGE_KEY = "halogen.settings.v1";

type Listener = (s: SettingsData) => void;

const merge = <T extends object>(base: T, over: unknown): T => {
  if (!over || typeof over !== "object") return structuredClone(base);
  const out: Record<string, unknown> = structuredClone(base) as Record<string, unknown>;
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    if (!(k in out)) continue;
    const b = out[k];
    if (b && typeof b === "object" && !Array.isArray(b)) out[k] = merge(b as object, v);
    else if (typeof v === typeof b) out[k] = v;
  }
  return out as T;
};

/** Persisted user settings with change notification. */
export class Settings {
  data: SettingsData;
  private listeners = new Set<Listener>();

  constructor() {
    let stored: unknown = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) stored = JSON.parse(raw);
    } catch {
      stored = null;
    }
    this.data = merge(DEFAULT_SETTINGS, stored);
    // v2: dynamic resolution became off by default; switch it off once for existing players too.
    const v = typeof (stored as { version?: unknown } | null)?.version === "number" ? (stored as { version: number }).version : 1;
    this.data.version = DEFAULT_SETTINGS.version;
    if (stored && v < 2) this.data.dynamicResolution = false;
    // v3: the crosshair centre dot became on by default; switch it on once for existing players.
    if (stored && v < 3) this.data.crosshair.dot = true;
    // v4: first person became the default camera and the default FOV 100 -> 90 (bigger targets);
    // switch existing players over once (V still toggles the camera, FOV stays adjustable).
    if (stored && v < 4) {
      this.data.thirdPerson = false;
      if (this.data.fov === 100) this.data.fov = 90;
    }
    // v6: the default mouse sensitivity became 4.5; existing players are moved to it once (still adjustable).
    if (stored && v < 6) this.data.sensitivity = 4.5;
    // v7: the default field of view became 85; existing players are moved to it once (still adjustable).
    if (stored && v < 7) this.data.fov = 85;
    // v8: third person is the default camera again; existing players are moved to it once (V still switches).
    if (stored && v < 8) this.data.thirdPerson = true;
    // v9: bullet trails (the pack's trail texture) are on by default; switch them on once for existing players.
    if (stored && v < 9) this.data.tracers = true;
    // v10: DEADSHOT-style settings: the crosshair outline became a thickness (0 = off).
    if (stored && v < 10 && !this.data.crosshair.outline) this.data.crosshair.outlineThickness = 0;
    if (stored && v < 10) this.save();
    // v11: first person is the default view; existing players are moved to it once (V still switches).
    if (stored && v < 11) {
      this.data.thirdPerson = false;
      this.save();
    }
    // v13: bullet trails are off, the field of view 100 and the sensitivity 3.5; existing players are moved once.
    if (stored && v < 13) {
      this.data.tracers = false;
      this.data.fov = 100;
      this.data.sensitivity = 3.5;
      this.save();
    }
    // v14: sound effects were too loud (hit ticks and shots); lowered once for existing players.
    if (stored && v < 14) {
      this.data.sfxVolume = Math.min(this.data.sfxVolume, 0.7);
      this.save();
    }
    // v17: the guard used to switch dynamic resolution on for good, which blurs the whole picture (menus included):
    // back to the fixed, sharp resolution that is the default.
    if (stored && v < 17) {
      this.data.dynamicResolution = false;
      this.data.renderScale = 1;
      this.data.qualityAuto = true;
      this.save();
    }
    // v16: the automatic graphics guard used to step down for good after the first seconds of hitching; the quality is
    // chosen from the machine again (a preset picked by hand in Settings is kept by switching Auto off there).
    if (stored && v < 16) {
      this.data.qualityAuto = true;
      this.save();
    }
    // v15: the name is asked on the first visit; players who already picked one are not asked.
    if (stored && v < 15 && this.data.playerName !== "Operator") this.data.nameSet = true;
    // v12: one gun per player: the old primary weapon becomes the gun.
    const oldGun = (stored as { loadout?: { primary?: unknown } } | null)?.loadout?.primary;
    if (stored && v < 12 && typeof oldGun === "string" && isValidLoadout({ weapon: oldGun as WeaponId })) this.data.loadout.weapon = oldGun as WeaponId;
    // A saved gun that no longer exists is replaced.
    if (!isValidLoadout(this.data.loadout)) this.data.loadout = { ...DEFAULT_LOADOUT };
    if (this.data.lobbyGun && !(this.data.lobbyGun in WEAPONS)) this.data.lobbyGun = "";
  }

  update(mut: (d: SettingsData) => void) {
    mut(this.data);
    this.save();
    for (const l of this.listeners) l(this.data);
  }

  onChange(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  resetSection(keys: (keyof SettingsData)[]) {
    this.update((d) => {
      for (const k of keys) (d as unknown as Record<string, unknown>)[k] = structuredClone(DEFAULT_SETTINGS[k]);
    });
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      /* storage unavailable (private mode) — settings stay in memory */
    }
  }
}

/** Human-readable label for a KeyboardEvent.code / mouse binding. */
export const bindingLabel = (code: string): string => {
  if (!code) return "—";
  if (code.startsWith("Mouse")) return ["LMB", "MMB", "RMB", "MB4", "MB5"][Number(code.slice(5))] ?? code;
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return "Num " + code.slice(6);
  const map: Record<string, string> = {
    Space: "Space",
    ShiftLeft: "L-Shift",
    ShiftRight: "R-Shift",
    ControlLeft: "L-Ctrl",
    ControlRight: "R-Ctrl",
    AltLeft: "L-Alt",
    AltRight: "R-Alt",
    Tab: "Tab",
    CapsLock: "Caps",
    Backquote: "`",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Enter: "Enter",
    Backspace: "Bksp",
  };
  return map[code] ?? code;
};

/** Vertical FOV (degrees) from the horizontal setting at a 16:9 reference. */
export const verticalFov = (horizontalDeg: number): number => {
  const h = (horizontalDeg * Math.PI) / 180;
  return (2 * Math.atan(Math.tan(h / 2) * (9 / 16)) * 180) / Math.PI;
};
