import * as THREE from "three";
import { isTeamMode, MODES, teamIndex, TEAM_COLORS, TEAM_NAMES, type ObjectiveSnapshot, type PlayerSnapshot, type WorldSnapshot } from "@halogen/shared";
import { h } from "./dom";

const hexColor = (c: number) => `#${c.toString(16).padStart(6, "0")}`;
const _p = new THREE.Vector3();

interface Marker {
  el: HTMLElement;
  label: HTMLElement;
  dist: HTMLElement;
  bar: HTMLElement;
  seen: number;
}

/**
 * The screen side of the objective modes: a marker over every control point and flag (clamped to the
 * screen edge when off to the side or behind you), and a status row under the score: the three
 * points A, B, C and how far each is taken, or both flags and who has them.
 */
export class ObjectiveMarkers {
  readonly el: HTMLElement;
  readonly status: HTMLElement;
  private readonly markers = new Map<number, Marker>();
  private frame = 0;
  private statusKey = "";

  constructor() {
    this.el = h("div", { class: "obj-markers" });
    this.status = h("div", { class: "obj-status hidden" });
  }

  private make(o: ObjectiveSnapshot): Marker {
    const label = h("b", null);
    const dist = h("small", null);
    const bar = h("i");
    const el = h("div", { class: `obj-marker ${o.kind}` }, label, h("div", { class: "om-bar" }, bar), dist);
    this.el.append(el);
    return { el, label, dist, bar, seen: 0 };
  }

  update(camera: THREE.PerspectiveCamera, snap: WorldSnapshot, me: PlayerSnapshot, width: number, height: number) {
    this.frame++;
    const team = isTeamMode(snap.mode) ? teamIndex(me.color) : -1;
    const show = !me.pending && snap.phase !== "ended" && MODES[snap.mode].kind !== "kills";
    for (const o of snap.objectives) {
      if (o.kind === "tag") continue;
      let m = this.markers.get(o.id);
      if (!m) {
        m = this.make(o);
        this.markers.set(o.id, m);
      }
      m.seen = this.frame;
      if (!show) {
        m.el.style.opacity = "0";
        continue;
      }
      const mine = o.team === team;
      const color = o.kind === "point" ? (o.team < 0 ? 0xaab0b8 : TEAM_COLORS[o.team]) : TEAM_COLORS[o.team];
      m.el.style.setProperty("--om", hexColor(color));
      m.label.textContent = o.kind === "point" ? o.label : mine ? "YOUR FLAG" : "ENEMY FLAG";
      m.bar.style.transform = `scaleX(${o.kind === "point" ? o.progress.toFixed(3) : 1})`;
      m.el.classList.toggle("mine", mine);
      m.el.classList.toggle("held", o.held);
      _p.set(o.x, o.y + (o.kind === "point" ? 5.2 : 3.2), o.z);
      const d = _p.distanceTo(camera.position);
      m.dist.textContent = `${Math.round(d)} m`;
      _p.project(camera);
      let x = (_p.x * 0.5 + 0.5) * width;
      let y = (-_p.y * 0.5 + 0.5) * height;
      if (_p.z > 1) {
        // Behind you: mirror it to the edge you should turn toward.
        x = width - x;
        y = height;
      }
      const margin = 56;
      x = Math.max(margin, Math.min(width - margin, x));
      y = Math.max(margin + 40, Math.min(height - margin, y));
      m.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      m.el.style.opacity = "1";
    }
    for (const [id, m] of this.markers) {
      if (m.seen === this.frame) continue;
      m.el.remove();
      this.markers.delete(id);
    }
    this.updateStatus(snap, me, team, show);
  }

  private updateStatus(snap: WorldSnapshot, me: PlayerSnapshot, team: number, show: boolean) {
    const kind = MODES[snap.mode].kind;
    const parts: string[] = [];
    const items: HTMLElement[] = [];
    if (show && kind === "points") {
      for (const o of snap.objectives.filter((x) => x.kind === "point")) {
        const rel = o.team < 0 ? "n" : o.team === team ? "a" : "b";
        parts.push(`${o.label}${rel}${Math.round(o.progress * 20)}${o.held ? "h" : ""}`);
        items.push(h("div", { class: `os-pt ${rel}${o.held ? " held" : ""}` }, h("b", null, o.label), h("i", { style: `transform:scaleX(${o.progress.toFixed(3)})` })));
      }
    } else if (show && kind === "flags") {
      for (const f of snap.objectives.filter((x) => x.kind === "flag")) {
        const mine = f.team === team;
        const carrier = f.carrier ? snap.players.find((p) => p.id === f.carrier) : undefined;
        const state = carrier ? (carrier.id === me.id ? "You have it" : `${carrier.name} has it`) : f.held ? "Dropped" : "At base";
        parts.push(`${f.team}${state}`);
        items.push(h("div", { class: `os-flag ${mine ? "a" : "b"}`, style: `--om:${hexColor(TEAM_COLORS[f.team])}` }, h("small", null, mine ? "Your flag" : "Enemy flag"), h("b", null, state)));
      }
    }
    const key = parts.join("|");
    if (key === this.statusKey) return;
    this.statusKey = key;
    this.status.classList.toggle("hidden", items.length === 0);
    this.status.replaceChildren(...items);
  }

  clear() {
    for (const m of this.markers.values()) m.el.remove();
    this.markers.clear();
    this.statusKey = "";
    this.status.replaceChildren();
    this.status.classList.add("hidden");
  }

  dispose() {
    this.clear();
    this.el.remove();
    this.status.remove();
  }
}

/** For notices: "Team A" / "Team B" by team index. */
export const teamName = (team: number) => TEAM_NAMES[team] ?? "";
