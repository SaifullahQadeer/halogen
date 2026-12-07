import * as THREE from "three";
import type { Room } from "@colyseus/sdk";
import { getMap, initPhysics, type MapDef, type MatchSettings, MAPS, TEAM_COLORS, isTeamMode } from "@halogen/shared";
import { MenuStage } from "./MenuStage";
import { VersionCheck } from "./VersionCheck";
import { AudioEngine } from "../audio/AudioEngine";
import { MoveTuning } from "../core/MoveTuning";
import { MapModels } from "../render/MapModels";
import { FpRig } from "../render/FpRig";
import { DownloadTracker } from "../core/DownloadTracker";
import { Input } from "../core/Input";
import { Settings } from "../core/Settings";
import { ClientGame } from "../game/ClientGame";
import { createCombatant, type Combatant } from "../render/Combatant";
import { OperatorLibrary } from "../render/RiggedAvatar";
import { ScanLibrary } from "../render/Scans";
import { TreeLibrary } from "../render/Trees";
import { BackdropLibrary } from "../render/Backdrop";
import { GunLibrary } from "../render/GunAssets";
import { TextureLibrary } from "../render/Textures";
import { GameRenderer } from "../render/GameRenderer";
import { OnlineService, servedByGameServer } from "../net/OnlineService";
import { LocalSession } from "../session/LocalSession";
import { NetworkSession } from "../session/NetworkSession";
import type { Session } from "../session/Session";
import { h } from "../ui/dom";
import { account } from "../net/Account";
import { askName } from "../ui/NamePrompt";
import { MainMenu, type Section } from "../ui/MainMenu";
import { padNavigate } from "../ui/PadNav";
import { selectWeapon } from "../ui/WeaponSelect";

/** "pick": the arena flies by behind the weapon window, before the match starts. */
type State = "loading" | "menu" | "pick" | "match";

/** Yield to the browser so progress paints; rAF stalls in background tabs, so fall back to a timer. */
const nextFrame = () =>
  new Promise<void>((r) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        r();
      }
    };
    requestAnimationFrame(finish);
    setTimeout(finish, 60);
  });

/** Top-level state machine: loading → menu ⇄ match. */
export class App {
  private readonly settings = new Settings();
  private readonly audio = new AudioEngine();
  private readonly online = new OnlineService(this.settings);
  private input!: Input;
  private gfx!: GameRenderer;
  private map!: MapDef;
  private state: State = "loading";
  private menu: MainMenu | null = null;
  private game: ClientGame | null = null;
  /** Off-scene warm-up operator; holds the compiled avatar shader for the session. */
  private warmAvatars: Combatant[] = [];
  private last = performance.now();
  private menuTime = 0;
  private lastMatch: { match: MatchSettings; name: string } | null = null;
  private version: VersionCheck | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly ui: HTMLElement,
  ) {}

  async start() {
    const bar = h("i");
    const step = h("div", { class: "step" }, "Initialising");
    const pct = h("div", { class: "pct" }, "0%");
    const loading = h("div", { class: "screen loading" }, h("div", { class: "brand" }, "HALOGEN"), h("div", { class: "bar" }, bar), pct, step);
    this.ui.append(loading);
    // Join the lobby channel now, not after the 80 MB download: friends see you online while you load.
    void this.online.connect(this.settings.data.serverUrl);
    const served = servedByGameServer().catch(() => false);
    const show = (p: number) => {
      bar.style.width = `${Math.round(p * 100)}%`;
      pct.textContent = `${Math.round(p * 100)}%`;
    };
    const progress = async (p: number, label: string) => {
      show(p);
      step.textContent = label;
      await nextFrame();
    };
    try {
      await progress(0.05, "Starting physics");
      await initPhysics();
      await progress(0.12, "Creating renderer");
      this.gfx = new GameRenderer(this.canvas);
      this.input = new Input(this.settings, this.canvas);
      // Controller: D-pad / stick / A move through the lobby menus (in a match ClientGame drives its overlays).
      this.input.onPadMenu((k) => {
        if (this.state !== "match") padNavigate(this.ui, k);
      });
      if (this.settings.data.qualityAuto) {
        const q = this.gfx.suggestedQuality();
        this.settings.update((d) => (d.quality = q));
      }
      // Downloading takes the middle of the bar, filled by the real share of the game's files received.
      const downloads = new DownloadTracker();
      const showDownload = () => {
        show(0.15 + downloads.fraction() * 0.55);
        step.textContent = downloads.label();
      };
      showDownload();
      const ticker = window.setInterval(showDownload, 150);
      try {
        TextureLibrary.painted = this.settings.data.paintedStyle;
        // Photos and every model load at the same time (they used to go one after the other).
        await Promise.all([this.gfx.materials.tex.preloadPhotos(() => undefined), ScanLibrary.load(), TreeLibrary.load(), BackdropLibrary.load(), GunLibrary.load(), MapModels.load([getMap(MAPS[this.settings.data.match.mapId] ? this.settings.data.match.mapId : "arena").model])]);
      } finally {
        window.clearInterval(ticker);
      }
      GunLibrary.applyFinishes(this.settings.data.gunFinish);
      await progress(0.72, "Building the map");
      if (!MAPS[this.settings.data.match.mapId]) this.settings.update((d) => (d.match.mapId = "arena"));
      this.map = getMap(this.settings.data.match.mapId);
      this.gfx.loadMap(this.map);
      this.gfx.setQuality(this.settings.data.quality, this.settings.data.renderScale, this.settings.data.dynamicResolution, this.settings.data.antiAliasing);
      await progress(0.8, "Compiling shaders (the first time takes a moment)");
      // Warm every shader/texture (incl. a sample combatant) so nothing compiles mid-fight.
      // Rigged operators (Mixamo GLBs) when installed; the procedural ones otherwise.
      const lib = await OperatorLibrary.load().catch((e) => (console.warn("operators:", e), null));
      const samples = Array.from({ length: Math.max(1, lib?.variants.length ?? 1) }, (_, i) => createCombatant(`warmup${i}`, 0x3fe0d0, true));
      if (lib) samples.push(createCombatant("warmup-match", 0x3fe0d0)); // matches draw the light LOD (its own shader variant)
      await this.gfx.warmup(samples.map((s) => s.root));
      // Keep the samples' materials alive: disposing them would release the compiled
      // skinned-operator programs and the first real avatar would recompile mid-match.
      this.warmAvatars = samples;
      await progress(1, "Ready");
    } catch (err) {
      console.error(err);
      step.replaceChildren();
      loading.append(
        h(
          "div",
          { class: "error" },
          "HALOGEN couldn't start: ",
          String((err as Error)?.message ?? err),
          h("br"),
          "A desktop browser with WebGL2 and WebAssembly is required.",
        ),
      );
      return;
    }

    this.applySettings();
    this.settings.onChange(() => this.applySettings());
    this.installUiSounds();
    loading.remove();
    if (!this.settings.data.nameSet) await askName(this.ui, this.settings);
    void account.init(this.settings);
    // Not needed in the menus: the first-person arms (11 MB) and the other maps' models load now, while the player
    // picks a mode; starting a match waits for them (prepareMatch) instead of the page load doing it.
    // (a few seconds after the menu is up, so decoding them never competes with its first frames)
    this.fpReady = new Promise<void>((r) => setTimeout(r, 4000)).then(() => FpRig.load()).then(() => MapModels.load()).catch(() => undefined);
    // Opened from the game server itself (a friend's Hostinger Preview link): straight to Online, so the
    // lobby channel is joined and everyone shows up under "Players online" at once.
    this.showMenu((await served) ? "online" : "play");
    // A newer build on the server: reload at once in the menus, after the match otherwise.
    this.version = new VersionCheck(() => {
      if (this.state === "match") this.game?.notify("A new version of HALOGEN is ready: it loads when you return to the menu");
      else location.reload();
    });
    requestAnimationFrame(this.loop);
    if (import.meta.env.DEV) {
      const self = this;
      (window as unknown as Record<string, unknown>).__halogen = {
        app: this,
        get game() {
          return self.game;
        },
        deploy: (bots = 5) => this.startMatch({ ...this.settings.data.match, botCount: bots }, this.settings.data.playerName, false),
        /** Load a map by id (dev). */
        loadMap: (id: string) => this.switchMap(id),
        /** Dev: render every map from `views[id]` (or its first showcase point) and save public/maps/<id>.jpg. */
        mapThumbs: async (views: Record<string, { pos: [number, number, number]; look: [number, number, number]; fov?: number }> = {}) => {
          const out: Record<string, number> = {};
          const prev = this.map.id;
          this.stage?.hide(true);
          // Only the maps named in `views` (all maps, at their showcase view, when none are).
          for (const id of Object.keys(Object.keys(views).length ? views : MAPS)) {
            await this.switchMap(id);
            const v = views[id] ?? { pos: [this.map.showcase[0].pos.x, this.map.showcase[0].pos.y, this.map.showcase[0].pos.z], look: [this.map.showcase[0].look.x, this.map.showcase[0].look.y, this.map.showcase[0].look.z] };
            const cam = this.gfx.camera;
            const showVm = this.gfx.showViewmodel;
            this.gfx.showViewmodel = false;
            this.state = "loading"; // the lobby stops driving the camera
            cam.position.set(...v.pos);
            cam.lookAt(...v.look);
            cam.fov = v.fov ?? 50;
            cam.updateProjectionMatrix();
            for (let i = 0; i < 4; i++) this.gfx.render(performance.now() / 1000, 1 / 60);
            const blob = await new Promise<Blob | null>((res) => {
              this.gfx.render(performance.now() / 1000, 1 / 60);
              this.gfx.renderer.domElement.toBlob(res, "image/jpeg", 0.86);
            });
            this.gfx.showViewmodel = showVm;
            if (blob) {
              await fetch(`/__assets/maps/${id}.jpg`, { method: "POST", body: blob });
              out[id] = blob.size;
            }
          }
          this.state = "menu";
          await this.switchMap(prev);
          this.stage?.hide(false);
          return out;
        },
        /** Reload rigged operators from another manifest (e.g. the synthetic test rig), re-warm shaders. */
        operators: async (manifest = "operators.json", synthetic = false) => {
          if (synthetic) await (await import("../tools/syntheticOperator")).buildSyntheticOperator();
          const lib = await OperatorLibrary.load(undefined, manifest);
          const samples = Array.from({ length: Math.max(1, lib?.variants.length ?? 1) }, (_, i) => createCombatant(`warmup${i}`, 0x3fe0d0));
          await this.gfx.warmup(samples.map((x) => x.root));
          this.warmAvatars.push(...samples);
          return lib ? lib.variants.map((v) => v.name) : null;
        },
        online: this.online,
        /** Quick-play into an online arena (server must be running). */
        quickOnline: async () => {
          if (this.online.status !== "online") await this.online.connect(this.settings.data.serverUrl);
          const room = await this.online.quickPlay({ name: this.settings.data.playerName, loadout: this.settings.data.loadout });
          await this.startOnline(room);
        },
        /** Stage operators for visual inspection (freezes the app loop). */
        showcase: async (opts: Record<string, unknown> = {}) => {
          const mod = await import("./devShowcase");
          this.state = "loading";
          document.getElementById("ui")!.style.display = "none";
          return mod.showcase(this.gfx, opts);
        },
        /** Contact sheet of one operator's animation over time (freezes the app loop). */
        motionSheet: async (opts: import("./devShowcase").MotionSheetOptions) => {
          const mod = await import("./devShowcase");
          this.state = "loading";
          document.getElementById("ui")!.style.display = "none";
          return mod.motionSheet(this.gfx, opts);
        },
        /** Numbers for an animation script: toe / hips / head heights and gun-to-aim error over time. */
        probeMotion: async (script: (t: number) => import("./devShowcase").ProbeStep, frames?: number, every?: number) =>
          (await import("./devShowcase")).probeMotion(this.gfx, script, frames, every),
        /** Freeze the app loop and render from a fixed camera: look([x,y,z], [tx,ty,tz]). */
        look: async (from: [number, number, number], at: [number, number, number], fov?: number) => {
          const mod = await import("./devShowcase");
          this.state = "loading";
          document.getElementById("ui")!.style.display = "none";
          mod.look(this.gfx, from, at, fov);
        },
        /** Median ms/frame and draw calls for a quality preset at the current camera. */
        bench: async (quality = "medium") => (await import("./devShowcase")).bench(this.gfx, quality),
        /** Advance the app by `seconds` at 60 fps without rAF (works in hidden tabs). */
        advance: (seconds: number) => {
          const frames = Math.round(seconds * 60);
          for (let i = 0; i < frames; i++) this.tickFrame(1 / 60, this.last + 1000 / 60, i === frames - 1);
        },
      };
    }
  }

  private applySettings() {
    const d = this.settings.data;
    this.gfx.setQuality(d.quality, d.renderScale, d.dynamicResolution, d.antiAliasing);
    this.audio.setVolumes(d.masterVolume, d.sfxVolume, d.ambienceVolume);
    GunLibrary.applyFinishes(d.gunFinish);
  }

  /** Subtle hover/click feedback on every interactive UI element. */
  private installUiSounds() {
    let lastHover: Element | null = null;
    this.ui.addEventListener("pointerover", (e) => {
      const t = (e.target as Element).closest(".btn, .nav-item, .weapon-card, .segmented button, .keycap, .ds-nav button, .ds-btn, .ds-key:not(:disabled)");
      if (t && t !== lastHover) this.audio.ui("hover");
      lastHover = t;
    });
    this.ui.addEventListener("pointerdown", (e) => {
      this.audio.unlock();
      const t = (e.target as Element).closest(".btn, .nav-item, .weapon-card, .segmented button, .keycap, .switch, .swatch, .ds-nav button, .ds-btn, .ds-key:not(:disabled), .ds-clear:not(:disabled), .ds-toggle:not(:disabled)");
      if (t) this.audio.ui("click");
    });
  }

  private stage: MenuStage | null = null;
  private stageUnsub: (() => void) | null = null;

  /** Lobby operator: team colour and loadout follow the settings. */
  private syncStage() {
    if (!this.stage) return;
    const d = this.settings.data;
    this.stage.setLook(d.lobbyGun || d.loadout.weapon, isTeamMode(d.match.mode) ? TEAM_COLORS[0] : 0x3fe0d0);
  }

  private showMenu(section: Section = "play") {
    if (this.version?.available) {
      location.reload();
      return;
    }
    this.state = "menu";
    this.gfx.showViewmodel = false;
    this.stage ??= new MenuStage(this.gfx, TEAM_COLORS[0]);
    this.stage.setStudio();
    this.syncStage();
    this.stageUnsub ??= this.settings.onChange(() => this.syncStage());
    this.menu = new MainMenu(
      this.settings,
      this.input,
      this.online,
      { onDeploy: (m, name) => void this.startMatch(m, name), onJoinOnline: (room) => void this.startOnline(room), onSelectMap: (id) => void this.switchMap(id) },
      section,
    );
    this.ui.append(this.menu.el);
    // Drag on the open centre of the lobby to turn the operator.
    const el = this.menu.el;
    let lastX = -1;
    el.addEventListener("pointerdown", (e) => {
      if (e.target !== el || e.button !== 0) return;
      lastX = e.clientX;
      el.setPointerCapture(e.pointerId);
      el.classList.add("turning");
    });
    el.addEventListener("pointermove", (e) => {
      if (lastX < 0) return;
      this.stage?.drag(e.clientX - lastX);
      lastX = e.clientX;
    });
    const up = () => {
      lastX = -1;
      this.stage?.release();
      el.classList.remove("turning");
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    if (matchMedia("(pointer: coarse)").matches && !matchMedia("(pointer: fine)").matches) {
      this.menu.el.append(h("div", { class: "notice" }, "HALOGEN is built for desktop browsers with a mouse and keyboard."));
    }
  }

  private fpReady: Promise<void> | null = null;
  private fpWarmed = false;

  /** Before the first match: the first-person arms are in and their shaders compiled (a short "getting ready" screen if not yet). */
  private async prepareMatch() {
    if (this.fpWarmed) return;
    const overlay = h("div", { class: "screen loading" }, h("div", { class: "brand" }, "HALOGEN"), h("div", { class: "step" }, "Getting your weapons ready"));
    this.ui.append(overlay);
    await nextFrame();
    await (this.fpReady ??= FpRig.load().then(() => MapModels.load()).catch(() => undefined));
    await this.gfx.warmup([], 20000);
    this.fpWarmed = true;
    overlay.remove();
  }

  /** Load a different map (dims the screen briefly, recompiles its shaders). */
  private async switchMap(id: string) {
    if (!MAPS[id] || this.map.id === id) return;
    const next = getMap(id);
    const overlay = h("div", { class: "screen loading" }, h("div", { class: "brand" }, "HALOGEN"), h("div", { class: "step" }, `Loading ${next.name}`));
    this.ui.append(overlay);
    await nextFrame();
    await MapModels.load([next.model]);
    this.map = next;
    this.gfx.loadMap(next);
    this.applySettings();
    await this.gfx.warmup(this.warmAvatars.map((a) => a.root));
    overlay.remove();
  }

  /** Offline match: load the arena, ask for the weapons over it (`askWeapon`), then deploy. */
  private async startMatch(match: MatchSettings, name: string, askWeapon = true) {
    this.audio.unlock();
    await this.prepareMatch();
    this.lastMatch = { match, name };
    await this.switchMap(match.mapId);
    if (askWeapon) {
      // Leave the lobby: the arena flies by behind the weapon window.
      this.menu?.dispose();
      this.menu = null;
      this.stage?.hide(true);
      this.state = "pick";
      this.gfx.showViewmodel = false;
      const ok = await selectWeapon(this.ui, this.settings, { onMap: true });
      if (!ok) {
        this.stage?.hide(false);
        this.showMenu("play");
        return;
      }
    }
    MoveTuning.apply(false);
    this.runSession(new LocalSession(match, name, this.settings.data.loadout));
  }

  /** Online: attach a predicted/interpolated session to a joined room. */
  private async startOnline(room: Room) {
    this.audio.unlock();
    await this.prepareMatch();
    let session: NetworkSession | null = null;
    try {
      // Online prediction must match the server: shipped movement values only.
      MoveTuning.apply(true);
      session = await NetworkSession.attach(room, this.settings.data.loadout);
      await this.switchMap(session.map.id);
      this.runSession(session);
    } catch (err) {
      console.error("[online] failed to start session", err);
      if (session) session.dispose();
      else void room.leave(true).catch(() => undefined);
      this.game = null;
      if (!this.menu) this.showMenu("online");
      else this.menu.show("online");
    }
  }

  private runSession(session: Session) {
    const game = new ClientGame(this.gfx, session, this.settings, this.input, this.audio, this.ui, {
      onExit: () => this.endMatch(false, session.online),
      onGroupLobby: () => this.backToGroup(session),
      onPlayAgain: () => this.endMatch(true, session.online),
    });
    this.menu?.dispose();
    this.menu = null;
    this.stageUnsub?.();
    this.stageUnsub = null;
    this.stage?.dispose();
    this.stage = null;
    this.game = game;
    this.state = "match";
  }

  /** A group's match ended: back to Home with the same room open as the private lobby. */
  private backToGroup(session: Session) {
    const room = session.detach?.() as Room | undefined;
    this.game?.dispose();
    this.game = null;
    this.showMenu("play");
    if (room) this.menu?.resumeGroup(room);
  }

  private endMatch(again: boolean, online: boolean) {
    this.game?.dispose();
    this.game = null;
    if (again && this.lastMatch && !online) {
      // Play again: startMatch asks for the weapon over the arena first.
      void this.startMatch(this.lastMatch.match, this.lastMatch.name);
    } else {
      this.showMenu(online ? "online" : "play");
    }
  }

  private loop = (now: number) => {
    const frameMs = now - this.last;
    const dt = Math.min(0.1, Math.max(0, frameMs / 1000));
    this.tickFrame(dt, now, true);
    this.gfx.reportFrame(frameMs, now);
    requestAnimationFrame(this.loop);
  };

  private tickFrame(dt: number, now: number, render: boolean) {
    this.last = now;
    this.input.pollPad();
    if (this.state === "match" && this.game) {
      this.game.frame(dt);
    } else if (this.state === "menu") {
      if (this.stage) this.stage.update(dt);
      else this.menuCamera(dt);
      this.gfx.effects.update(dt);
    } else if (this.state === "pick") {
      this.menuCamera(dt);
      this.gfx.effects.update(dt);
    }
    if (render) this.gfx.render(now / 1000, dt);
  }

  /** Slow cinematic flythrough between the map's showcase points. */
  private menuCamera(dt: number) {
    this.menuTime += dt;
    const pts = this.map.showcase;
    const seg = 14;
    const t = (this.menuTime / seg) % pts.length;
    const i = Math.floor(t);
    const f = t - i;
    const e = f * f * (3 - 2 * f);
    const a = pts[i],
      b = pts[(i + 1) % pts.length];
    const cam = this.gfx.camera;
    cam.position.set(a.pos.x + (b.pos.x - a.pos.x) * e, a.pos.y + (b.pos.y - a.pos.y) * e, a.pos.z + (b.pos.z - a.pos.z) * e);
    const look = new THREE.Vector3(a.look.x + (b.look.x - a.look.x) * e, a.look.y + (b.look.y - a.look.y) * e, a.look.z + (b.look.z - a.look.z) * e);
    cam.lookAt(look);
    if (cam.fov !== 55) {
      cam.fov = 55;
      cam.updateProjectionMatrix();
    }
  }
}
