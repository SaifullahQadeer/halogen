import { TEAM_COLORS, TEAM_NAMES, teamIndex, WEAPONS, type PlayerSnapshot, type WeaponId, type WorldSnapshot } from "@halogen/shared";
import type { NetStats } from "../session/Session";
import { bindingLabel, type SettingsData } from "../core/Settings";
import { applyCrosshair } from "./Crosshair";
import { h, hex, setText, toggleClass } from "./dom";

export interface HudFrame {
  me: PlayerSnapshot;
  snap: WorldSnapshot;
  spreadPx: number;
  fps: number;
  target: { name: string; health: number; color: number } | null;
  scoped: number;
  /** Aim-down-sights amount (0..1): shows the sight's red dot on unscoped guns. */
  ads?: number;
  crosshairVisible: boolean;
  /** Online diagnostics (null offline). */
  net: NetStats | null;
  /** Render scale in use and GPU frame time. */
  perf?: { scale: number; gpuMs: number; frameAvg?: number; frameP95?: number };
  /** Camera ground position and yaw (directional damage indicators track the attacker). */
  view?: { x: number; z: number; yaw: number };
}

interface DamageArc {
  el: HTMLElement;
  x: number;
  z: number;
  life: number;
  strength: number;
}

const fmtTime = (s: number) => {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** In-match heads-up display. Cheap per-frame updates (diffed writes). */
export class Hud {
  readonly el: HTMLElement;
  private timer: HTMLElement;
  private myKills: HTMLElement;
  private leaderKills: HTMLElement;
  private leaderLabel: HTMLElement;
  private limit: HTMLElement;
  private fps: HTMLElement;
  private health: HTMLElement;
  private hpNum: HTMLElement;
  private hpFill: HTMLElement;
  private hpLag: HTMLElement;
  private protect: HTMLElement;
  private ammoMag: HTMLElement;
  private ammoMax: HTMLElement;
  private wName: HTMLElement;
  private fMode: HTMLElement;
  private fModePulse = 0;
  private reloadBar: HTMLElement;
  private reloadFill: HTMLElement;
  private slots: HTMLElement[];
  private hint: HTMLElement;
  private crosshair: HTMLElement;
  private hitmarker: HTMLElement;
  private hitTimer = 0;
  private hitAge = 1;
  private arcs: DamageArc[] = [];
  private targetEl: HTMLElement;
  private targetName: HTMLElement;
  private targetBar: HTMLElement;
  private dmgRing: HTMLElement;
  private killfeed: HTMLElement;
  private notify: HTMLElement;
  private vignette: HTMLElement;
  private scope: HTMLElement;
  private adsDot: HTMLElement;
  private elim: HTMLElement;
  private elimTimer: ReturnType<typeof setTimeout> | null = null;
  private hurtPulse = 0;
  private lastHp = 100;

  private myLabel!: HTMLElement;
  private meChip!: HTMLElement;
  private leaderChip!: HTMLElement;
  private teamShown = -2;
  private meProg!: HTMLElement;
  private leaderProg!: HTMLElement;
  private stats: HTMLElement;
  private callsign: HTMLElement;
  private pips: HTMLElement;
  private pipCount = -1;
  private pipShown = -1;

  constructor(private settings: SettingsData) {
    const chip = (cls: string, label: string) => {
      const b = h("b", null, "0");
      const span = h("span", null, label);
      const prog = h("i", { class: "chip-prog" });
      return { el: h("div", { class: `hud-chip ${cls}` }, b, span, h("div", { class: "chip-track" }, prog)), b, span, prog };
    };
    const me = chip("me", "You");
    const leader = chip("enemy", "Leader");
    const timerB = h("b", null, "0:00");
    const limitB = h("span", null, "First to 25");
    const timer = { el: h("div", { class: "hud-chip timer" }, timerB, limitB), b: timerB };
    const limit = { b: limitB };
    this.meProg = me.prog;
    this.leaderProg = leader.prog;
    this.myKills = me.b;
    this.myLabel = me.span;
    this.meChip = me.el;
    this.leaderChip = leader.el;
    this.timer = timer.b;
    this.leaderKills = leader.b;
    this.leaderLabel = leader.span;
    this.limit = limit.b;
    this.fps = h("div", { class: "hud-fps" });
    this.hpNum = h("span", { class: "hp-num" }, "100");
    this.hpFill = h("i");
    this.hpLag = h("em");
    this.protect = h("div", { class: "hud-protect" }, "SPAWN SHIELD");
    this.callsign = h("span", { class: "hp-name" });
    this.stats = h("div", { class: "hp-stats" });
    this.health = h(
      "div",
      { class: "hud-health" },
      h("div", { class: "hp-head" }, this.callsign, this.stats),
      h("div", { class: "hp-row" }, h("span", { class: "hp-cross" }), this.hpNum, h("span", { class: "hp-label" }, "HP")),
      h("div", { class: "hp-bar" }, this.hpLag, this.hpFill),
      this.protect,
    );
    this.pips = h("div", { class: "ammo-pips" });
    this.ammoMag = h("span", { class: "ammo-mag" }, "30");
    this.ammoMax = h("span", { class: "ammo-max" }, "/ 30");
    this.wName = h("div", { class: "w-name" });
    this.fMode = h("div", { class: "fire-mode" });
    this.reloadFill = h("i");
    this.reloadBar = h("div", { class: "reload-bar" }, this.reloadFill);
    this.slots = [0, 1].map(() => h("div", { class: "slot" }));
    this.hint = h("div", { class: "hud-hint" });
    this.crosshair = h("div", { class: "crosshair" });
    this.hitmarker = h("div", { class: "hitmarker" }, h("i"), h("i"), h("i"), h("i"));
    this.targetName = h("span");
    this.targetBar = h("i");
    this.targetEl = h("div", { class: "target-name" }, this.targetName, h("div", { class: "tbar" }, this.targetBar));
    this.dmgRing = h("div", { class: "dmg-ring" });
    this.killfeed = h("div", { class: "killfeed" });
    this.notify = h("div", { class: "notify" });
    this.vignette = h("div", { class: "vignette" });
    // Scope: thick posts from the rim, a fine cross with mil ticks, lit centre dot.
    const ticks = h("div", { class: "sc-ticks" });
    for (const axis of ["x", "y"]) for (const d of [-4, -3, -2, -1, 1, 2, 3, 4]) ticks.append(h("i", { class: `sc-tick ${axis}`, style: `--d:${d}` }));
    this.scope = h(
      "div",
      { class: "scope" },
      h("div", { class: "sc-lens" }),
      h("div", { class: "sc-post l" }),
      h("div", { class: "sc-post r" }),
      h("div", { class: "sc-post b" }),
      h("div", { class: "sc-line h" }),
      h("div", { class: "sc-line v" }),
      ticks,
      h("div", { class: "center-dot" }),
    );
    this.adsDot = h("div", { class: "ads-dot" });
    this.elim = h("div", { class: "elim hidden" });

    this.el = h(
      "div",
      { class: "hud" },
      this.vignette,
      this.scope,
      this.adsDot,
      h("div", { class: "hud-top" }, me.el, timer.el, leader.el),
      this.fps,
      this.killfeed,
      this.crosshair,
      this.hitmarker,
      this.targetEl,
      this.dmgRing,
      this.notify,
      this.elim,
      this.hint,
      this.health,
      h("div", { class: "hud-ammo" }, h("div", { class: "w-head" }, this.wName, this.fMode), h("div", { class: "ammo-row" }, this.ammoMag, this.ammoMax), this.pips, this.reloadBar, h("div", { class: "slots" }, ...this.slots)),
    );
  }

  setSettings(s: SettingsData) {
    this.settings = s;
  }

  update(f: HudFrame, dt: number) {
    const { me, snap } = f;
    // Top bar.
    setText(this.timer, snap.phase === "waiting" ? "LOBBY" : snap.phase === "ended" ? "END" : snap.timeLeft > 0 ? fmtTime(snap.timeLeft) : "∞");
    const team = snap.mode === "tdm" ? teamIndex(me.color) : -1;
    if (team !== this.teamShown) {
      // Team modes: your team's total against the enemy's, in team colours.
      this.teamShown = team;
      const tint = (el: HTMLElement, t: number) => (t >= 0 ? el.style.setProperty("--team", `#${TEAM_COLORS[t].toString(16).padStart(6, "0")}`) : el.style.removeProperty("--team"));
      tint(this.meChip, team);
      tint(this.leaderChip, team >= 0 ? 1 - team : -1);
      setText(this.myLabel, team >= 0 ? `${TEAM_NAMES[team]} (you)` : "You");
    }
    if (team >= 0) {
      setText(this.myKills, String(snap.teamScores[team]));
      setText(this.leaderKills, String(snap.teamScores[1 - team]));
      setText(this.leaderLabel, TEAM_NAMES[1 - team]);
    } else {
      setText(this.myKills, String(me.kills));
      let leader: PlayerSnapshot | null = null;
      for (const p of snap.players) if (p.id !== me.id && !p.pending && (!leader || p.kills > leader.kills)) leader = p;
      setText(this.leaderKills, String(leader?.kills ?? 0));
      setText(this.leaderLabel, leader ? leader.name.slice(0, 10) : "Leader");
    }
    setText(this.limit, snap.phase === "waiting" ? "Pre-match" : `First to ${snap.killLimit}`);
    {
      const mine = team >= 0 ? snap.teamScores[team] : me.kills;
      const theirs = Number(this.leaderKills.textContent) || 0;
      const lim = Math.max(1, snap.killLimit);
      this.meProg.style.transform = `scaleX(${Math.min(1, mine / lim).toFixed(3)})`;
      this.leaderProg.style.transform = `scaleX(${Math.min(1, theirs / lim).toFixed(3)})`;
    }
    setText(this.callsign, me.name);
    const acc = me.shotsFired > 0 ? `${Math.round((me.shotsHit / me.shotsFired) * 100)}%` : "—";
    setText(this.stats, `K ${me.kills}  ·  D ${me.deaths}  ·  ACC ${acc}`);
    const parts: string[] = [];
    if (this.settings.showFps) {
      parts.push(`${Math.round(f.fps)} FPS`);
      if (f.perf) parts.push(...(f.perf.frameAvg ? [`${f.perf.frameAvg.toFixed(1)} ms (p95 ${(f.perf.frameP95 ?? 0).toFixed(1)})`] : []), `${Math.round(f.perf.scale * 100)}% res`, ...(f.perf.gpuMs ? [`GPU ${f.perf.gpuMs.toFixed(1)} ms`] : []));
    }
    if (f.net) {
      parts.push(`${f.net.ping} ms`);
      if (this.settings.showNetStats) parts.push(`interp ${f.net.interpMs} ms`, `corr ${f.net.corrections}/s`, `drops ${f.net.underruns}/s`, `${f.net.kbps} KiB/s`);
    }
    toggleClass(this.fps, "hidden", parts.length === 0);
    toggleClass(this.fps, "bad", !!f.net && f.net.ping > 150);
    setText(this.fps, parts.join(" · "));

    // Health.
    const hp = Math.ceil(me.health);
    setText(this.hpNum, String(Math.max(0, hp)));
    const frac = Math.max(0, me.health / 100);
    this.hpFill.style.transform = `scaleX(${frac})`;
    this.hpLag.style.transform = `scaleX(${frac})`;
    toggleClass(this.health, "low", hp <= 35);
    toggleClass(this.protect, "hidden", me.protectedFor <= 0);
    if (hp < this.lastHp - 0.5) this.hurtPulse = Math.min(1, this.hurtPulse + (this.lastHp - hp) / 45);
    this.lastHp = hp;
    this.hurtPulse = Math.max(0, this.hurtPulse - dt * 1.6);
    const lowPulse = hp <= 35 && me.alive ? 0.35 + Math.sin(performance.now() / 260) * 0.12 : 0;
    this.vignette.style.opacity = String(Math.min(1, Math.max(this.hurtPulse, lowPulse)));

    // Ammo & weapon.
    const w = WEAPONS[me.weapon];
    const ammo = me.ammo[me.slot];
    setText(this.ammoMag, String(ammo));
    setText(this.ammoMax, `/ ${w.magSize}`);
    toggleClass(this.ammoMag, "empty", ammo === 0);
    toggleClass(this.ammoMag, "low", ammo > 0 && ammo <= Math.ceil(w.magSize * 0.25));
    // Round counter: one pip per round (magazines up to 40), lit while loaded.
    const n = w.magSize <= 40 ? w.magSize : 0;
    if (n !== this.pipCount) {
      this.pipCount = n;
      this.pipShown = -1;
      this.pips.replaceChildren(...Array.from({ length: n }, () => h("i")));
      toggleClass(this.pips, "hidden", n === 0);
      toggleClass(this.pips, "dense", n > 12);
    }
    if (n > 0 && ammo !== this.pipShown) {
      this.pipShown = ammo;
      const kids = this.pips.children;
      for (let i = 0; i < kids.length; i++) toggleClass(kids[i] as HTMLElement, "off", i >= ammo);
    }
    setText(this.wName, w.name);
    const modes = w.fireModes;
    setText(this.fMode, modes.length > 1 ? `${me.fireMode.toUpperCase()} · ${bindingLabel(this.settings.bindings.fireMode)}` : me.fireMode.toUpperCase());
    this.fModePulse = Math.max(0, this.fModePulse - dt * 3);
    toggleClass(this.fMode, "pulse", this.fModePulse > 0);
    toggleClass(this.reloadBar, "hidden", me.reload < 0);
    if (me.reload >= 0) this.reloadFill.style.transform = `scaleX(${me.reload})`;
    const ids: WeaponId[] = [me.loadout.primary, me.loadout.secondary];
    const keys = [this.settings.bindings.primary, this.settings.bindings.secondary];
    this.slots.forEach((el, i) => {
      const label = `${bindingLabel(keys[i])}|${WEAPONS[ids[i]].name.split(" ")[0]}`;
      if (el.dataset.label !== label) {
        el.dataset.label = label;
        el.replaceChildren(h("kbd", null, bindingLabel(keys[i])), WEAPONS[ids[i]].name.split(" ")[0]);
      }
      toggleClass(el, "on", me.slot === i);
    });

    let hint = "";
    if (me.alive) {
      if (me.reload >= 0) hint = "Reloading";
      else if (ammo === 0) hint = `Out of ammo · ${bindingLabel(this.settings.bindings.reload)}`;
      else if (ammo <= Math.ceil(w.magSize * 0.2)) hint = `Low ammo · ${bindingLabel(this.settings.bindings.reload)}`;
    }
    setText(this.hint, hint);

    // Crosshair & scope.
    applyCrosshair(this.crosshair, this.settings.crosshair, f.spreadPx);
    this.crosshair.style.opacity = f.crosshairVisible ? "1" : "0";
    this.scope.style.opacity = String(f.scoped);
    // Red-dot / iron-sight aim point while aiming an unscoped gun (the scanned optics have no lit reticle).
    const dot = f.scoped > 0 ? 0 : Math.min(1, Math.max(0, ((f.ads ?? 0) - 0.55) / 0.3));
    const dotS = dot.toFixed(2);
    if (this.adsDot.style.opacity !== dotS) this.adsDot.style.opacity = dotS;

    // Hitmarker: pops on impact, then fades.
    this.hitTimer = Math.max(0, this.hitTimer - dt);
    this.hitAge += dt;
    if (this.hitTimer > 0 || this.hitmarker.style.opacity !== "0") {
      this.hitmarker.style.opacity = String(Math.min(1, this.hitTimer / 0.12));
      this.hitmarker.style.transform = `scale(${(1 + 0.55 * Math.exp(-this.hitAge * 22)).toFixed(3)})`;
    }

    // Target name.
    toggleClass(this.targetEl, "hidden", !f.target);
    if (f.target) {
      setText(this.targetName, f.target.name);
      this.targetName.style.color = hex(f.target.color);
      this.targetBar.style.transform = `scaleX(${Math.max(0, f.target.health / 100)})`;
    }

    // Damage direction: each arc keeps pointing at where the shot came from as you turn.
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.life -= dt;
      if (a.life <= 0) {
        a.el.remove();
        this.arcs.splice(i, 1);
        continue;
      }
      if (f.view) {
        const angTo = Math.atan2(-(a.x - f.view.x), -(a.z - f.view.z));
        let rel = f.view.yaw - angTo;
        rel = Math.atan2(Math.sin(rel), Math.cos(rel));
        a.el.style.transform = `rotate(${rel.toFixed(4)}rad)`;
      }
      a.el.style.opacity = (Math.min(1, a.life / 0.7) * a.strength).toFixed(3);
    }
    // Kill feed expiry.
    const now = performance.now();
    for (const item of Array.from(this.killfeed.children) as HTMLElement[]) {
      const age = now - Number(item.dataset.t);
      if (age > 6000) item.remove();
      else if (age > 5000) item.style.opacity = "0";
    }
  }

  /** Briefly highlight the fire-mode badge after switching. */
  fireModeChanged() {
    this.fModePulse = 1;
  }

  hit(kind: "body" | "head" | "kill") {
    // A kill marker is not downgraded by a pellet landing in the same frame.
    if (!(kind === "body" && this.hitmarker.classList.contains("kill") && this.hitTimer > 0.2)) {
      this.hitmarker.classList.remove("head", "kill");
      if (kind !== "body") this.hitmarker.classList.add(kind);
    }
    this.hitTimer = kind === "kill" ? 0.5 : 0.28;
    this.hitAge = 0;
  }

  /** Incoming damage from world position (x, z); bigger hits draw a stronger arc. */
  damageFrom(x: number, z: number, amount: number) {
    const strength = Math.min(1, 0.45 + amount / 45);
    // Repeated hits from the same spot refresh one arc instead of piling up.
    const same = this.arcs.find((a) => Math.hypot(a.x - x, a.z - z) < 1.5);
    if (same) {
      same.life = 1.6;
      same.strength = Math.min(1, Math.max(same.strength, strength) + 0.1);
      same.x = x;
      same.z = z;
      return;
    }
    const el = h("div", { class: "dmg-arc" });
    this.dmgRing.append(el);
    this.arcs.push({ el, x, z, life: 1.6, strength });
    while (this.arcs.length > 5) this.arcs.shift()!.el.remove();
  }

  killFeed(killer: PlayerSnapshot | undefined, victim: PlayerSnapshot | undefined, weapon: WeaponId, headshot: boolean, involvesMe: boolean) {
    if (!victim) return;
    const name = (p: PlayerSnapshot | undefined) => h("span", { style: { color: p ? hex(p.color) : "#fff" } }, p?.name ?? "?");
    const self = !killer || killer.id === victim.id;
    const item = h(
      "div",
      { class: `kf-item${involvesMe ? " me" : ""}` },
      self ? null : name(killer),
      h("span", { class: "kf-w" }, self ? "Fell" : WEAPONS[weapon].name.split(" ")[0]),
      headshot ? h("span", { class: "kf-hs" }, "◎") : null,
      name(victim),
    );
    item.dataset.t = String(performance.now());
    this.killfeed.append(item);
    while (this.killfeed.children.length > 5) this.killfeed.firstElementChild?.remove();
  }

  /** Neutral one-line entry in the feed (joins, leaves). */
  info(text: string) {
    const item = h("div", { class: "kf-item info" }, text);
    item.dataset.t = String(performance.now());
    this.killfeed.append(item);
    while (this.killfeed.children.length > 5) this.killfeed.firstElementChild?.remove();
  }

  /** Big centre banner for your kill: ELIMINATED + the victim's name, headshot and range. */
  eliminated(name: string, color: number, headshot: boolean, weapon: WeaponId, distance: number, streak?: string) {
    this.elim.replaceChildren(
      h("div", { class: "elim-tag" }, headshot ? "Headshot" : "Enemy down"),
      h("div", { class: "elim-title" }, "Eliminated"),
      h("div", { class: "elim-name", style: { color: hex(color) } }, name),
      h("div", { class: "elim-meta" }, `${WEAPONS[weapon].name} · ${Math.round(distance)} m · +${headshot ? 125 : 100}`),
      h("div", { class: `elim-streak${streak ? "" : " hidden"}` }, streak ?? ""),
    );
    // Restart the entrance animation on back-to-back kills.
    this.elim.classList.add("hidden");
    void this.elim.offsetWidth;
    this.elim.classList.remove("hidden", "out");
    if (this.elimTimer) clearTimeout(this.elimTimer);
    this.elimTimer = setTimeout(() => {
      this.elim.classList.add("out");
      this.elimTimer = setTimeout(() => this.elim.classList.add("hidden"), 320);
    }, 2200);
  }

  notice(text: string, sub?: string, streak = false) {
    const item = h("div", { class: `notify-item${streak ? " streak" : ""}` }, text, sub ? h("small", null, sub) : null);
    this.notify.append(item);
    while (this.notify.children.length > 3) this.notify.firstElementChild?.remove();
    setTimeout(() => {
      item.style.transition = "opacity 300ms";
      item.style.opacity = "0";
      setTimeout(() => item.remove(), 320);
    }, 1800);
  }

  /** Not yet in the match (team pick): hide combat elements, keep the kill feed and notices. */
  setPending(on: boolean) {
    toggleClass(this.el, "pending", on);
  }

  reset() {
    this.elim.classList.add("hidden");
    this.killfeed.replaceChildren();
    this.notify.replaceChildren();
    this.dmgRing.replaceChildren();
    this.arcs = [];
    this.lastHp = 100;
    this.hurtPulse = 0;
  }
}
