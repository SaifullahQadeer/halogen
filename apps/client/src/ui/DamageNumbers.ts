import * as THREE from "three";
import { h } from "./dom";

interface Num {
  el: HTMLElement;
  active: boolean;
  victim: string;
  amount: number;
  shown: number;
  head: boolean;
  kill: boolean;
  cls: string;
  age: number;
  life: number;
  pop: number;
  pos: THREE.Vector3;
  drift: number;
}

const POOL = 14;
const STACK_WINDOW = 0.45;
const _p = new THREE.Vector3();

/**
 * Floating damage numbers at the point of impact. Rapid hits on one target
 * (shotgun pellets, full-auto bursts) stack into a single counting number.
 * Pooled elements moved with compositor-only writes (transform/opacity).
 */
export class DamageNumbers {
  readonly el: HTMLElement;
  private readonly nums: Num[] = [];
  enabled = true;

  constructor() {
    this.el = h("div", { class: "dmg-nums" });
    for (let i = 0; i < POOL; i++) {
      const el = h("div", { class: "dmg-num" });
      el.style.opacity = "0";
      this.el.append(el);
      this.nums.push({ el, active: false, victim: "", amount: 0, shown: -1, head: false, kill: false, cls: "", age: 0, life: 0, pop: 0, pos: new THREE.Vector3(), drift: 0 });
    }
  }

  add(victim: string, at: THREE.Vector3, amount: number, head: boolean, kill: boolean) {
    if (!this.enabled || amount <= 0) return;
    let n = this.nums.find((x) => x.active && x.victim === victim && x.age < STACK_WINDOW && !x.kill);
    if (n) {
      n.amount += amount;
      n.head ||= head;
      n.age = Math.min(n.age, 0.1);
      n.pos.copy(at);
    } else {
      n = this.nums.find((x) => !x.active) ?? this.nums.reduce((a, b) => (b.age > a.age ? b : a));
      n.active = true;
      n.victim = victim;
      n.amount = amount;
      n.head = head;
      n.age = 0;
      n.pos.copy(at);
      // Successive numbers fan out instead of stacking on top of each other.
      n.drift = (Math.random() - 0.5) * 0.5;
    }
    n.kill ||= kill;
    n.life = n.kill ? 1.25 : 0.95;
    n.pop = 1;
  }

  update(dt: number, camera: THREE.PerspectiveCamera, width: number, height: number) {
    let any = false;
    for (const n of this.nums) {
      if (!n.active) continue;
      any = true;
      n.age += dt;
      n.pop = Math.max(0, n.pop - dt * 8);
      if (n.age >= n.life) {
        n.active = false;
        n.el.style.opacity = "0";
        continue;
      }
      // Rise and fan out, easing off.
      const ease = 1 - Math.exp(-n.age * 3.5);
      _p.copy(n.pos);
      _p.y += 0.25 + 0.55 * ease;
      _p.x += n.drift * ease;
      const dist = _p.distanceTo(camera.position);
      _p.project(camera);
      if (_p.z > 1 || _p.z < -1) {
        n.el.style.opacity = "0";
        continue;
      }
      const x = (_p.x * 0.5 + 0.5) * width;
      const y = (-_p.y * 0.5 + 0.5) * height;
      const distScale = THREE.MathUtils.clamp(9 / dist, 0.72, 1.15);
      const scale = distScale * (1 + 0.5 * n.pop * n.pop);
      const fade = Math.min(1, (n.life - n.age) / 0.3);
      const amount = Math.round(n.amount);
      if (amount !== n.shown) {
        n.el.textContent = String(amount);
        n.shown = amount;
      }
      const cls = n.kill ? "dmg-num kill" : n.head ? "dmg-num head" : "dmg-num";
      if (cls !== n.cls) {
        n.el.className = cls;
        n.cls = cls;
      }
      n.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      n.el.style.opacity = fade.toFixed(3);
    }
    return any;
  }

  clear() {
    for (const n of this.nums) {
      n.active = false;
      n.el.style.opacity = "0";
    }
  }
}
