import { describe, expect, it } from "vitest";
import { CROUCH_WALK_RISE, HITBOX, LagHistory, RUN_HEAD_DROP, RUN_HEAD_FORWARD, SLIDE_BODY_DROP, SLIDE_HEAD_DROP, hitTestPose, headCenter, type HitboxPose, type SimPlayer } from "../src";

/**
 * Head hitbox vs the drawn operator. The upper body faces the aim and the head is kept over the capsule axis
 * (RiggedAvatar.anchorHead), so the hitbox has no sideways / forward shift with the velocity: only the height
 * changes (running a little lower, crouch-walking higher, a slide = the crouch height). All of it is a function
 * of the pose (crouch, vx, vz), so prediction, the server and the lag-compensation history agree.
 */
const pose = (over: Partial<HitboxPose> = {}): HitboxPose => ({ x: 3, y: 1, z: -2, crouch: 0, alive: true, vx: 0, vz: 0, ...over });
const head = (p: HitboxPose) => headCenter(p, { x: 0, y: 0, z: 0 });

describe("slide hitbox", () => {
  it("drops the head and body top while sliding, and only then", () => {
    const base: HitboxPose = { x: 0, y: 0, z: 0, crouch: 1, alive: true, vx: 0, vz: -10 };
    const still = head(base).y;
    const sliding = head({ ...base, slide: 1 }).y;
    expect(still - sliding).toBeCloseTo(SLIDE_HEAD_DROP, 5);
    // The drawn sliding head is ~1.0 m up: the sphere must cover it.
    expect(Math.abs(sliding - 1.0)).toBeLessThan(HITBOX.headRadius);
    // A ray at the old crouch head height passes over a sliding target's head.
    const o = { x: 0, y: still + HITBOX.headRadius * 0.9, z: 6 };
    const d = { x: 0, y: 0, z: -1 };
    expect(hitTestPose({ ...base, slide: 1 }, o, d, 50)).toBeNull();
    expect(hitTestPose(base, o, d, 50)?.head).toBe(true);
    expect(SLIDE_BODY_DROP).toBeGreaterThan(0);
  });
});

describe("head hitbox", () => {
  it("stands at 1.59 m and crouches to 1.13 m, over the capsule axis", () => {
    const s = head(pose());
    expect(s.x).toBe(3);
    expect(s.z).toBe(-2);
    expect(s.y - 1).toBeCloseTo(HITBOX.headOffsetStand, 6);
    expect(head(pose({ crouch: 1 })).y - 1).toBeCloseTo(HITBOX.headOffsetCrouch, 6);
  });

  it("runs lower and leans the head the way it travels (the clip-driven run pose)", () => {
    for (const [vx, vz] of [
      [0, -7.5],
      [7.5, 0],
      [-7.5, 0],
      [0, 7.5],
      [5.3, -5.3],
    ]) {
      const r = head(pose({ vx, vz }));
      const v = Math.hypot(vx, vz);
      expect(r.x).toBeCloseTo(3 + (vx / v) * RUN_HEAD_FORWARD, 6);
      expect(r.z).toBeCloseTo(-2 + (vz / v) * RUN_HEAD_FORWARD, 6);
      expect(r.y - 1).toBeCloseTo(HITBOX.headOffsetStand - RUN_HEAD_DROP, 6);
    }
  });

  it("rises while crouch-walking and is back at the crouch height in a slide (crouched at 19 m/s)", () => {
    const idle = head(pose({ crouch: 1 })).y;
    const walk = head(pose({ crouch: 1, vx: 3.3 })).y;
    const slide = head(pose({ crouch: 1, vx: 19 })).y;
    expect(walk - idle).toBeCloseTo(CROUCH_WALK_RISE, 3);
    expect(slide).toBeCloseTo(idle, 6);
    // a slide decays to ~4.1 m/s by its end (Movement slideFriction): no crouch-walk rise from there up
    for (const v of [4.1, 4.2, 5, 12]) expect(head(pose({ crouch: 1, vx: v })).y).toBeCloseTo(idle, 6);
    // the full crouch-walk speed still gets the whole rise
    expect(head(pose({ crouch: 1, vx: 3.3 })).y - idle).toBeCloseTo(CROUCH_WALK_RISE, 3);
    // continuous in the speed (no step)
    let prev = head(pose({ crouch: 1, vx: 0 })).y;
    for (let v = 0.02; v <= 8; v += 0.02) {
      const y = head(pose({ crouch: 1, vx: v })).y;
      expect(Math.abs(y - prev)).toBeLessThan(0.02);
      prev = y;
    }
  });

  it("hits where the head is drawn: a ray through the crouch-walk head centre scores a headshot", () => {
    const p = pose({ crouch: 1, vx: 3.3 });
    const c = head(p);
    const o = { x: c.x, y: c.y, z: c.z + 6 };
    const hit = hitTestPose(p, o, { x: 0, y: 0, z: -1 }, 50);
    expect(hit?.head).toBe(true);
    // a crouch-walking player is not hit as a headshot at the (25 cm lower) idle crouch head height
    const lowRay = hitTestPose(p, { x: c.x, y: c.y - CROUCH_WALK_RISE - 0.05, z: c.z + 6 }, { x: 0, y: 0, z: -1 }, 50);
    expect(lowRay?.head).not.toBe(true);
  });

  it("the lag-compensation history keeps the velocity the head height depends on", () => {
    const h = new LagHistory(8);
    const pl = { id: "a", pos: { x: 1, y: 0, z: 2 }, vel: { x: 3.3, y: 0, z: 0 }, crouch: 1, alive: true } as unknown as SimPlayer;
    h.record(5, [pl]);
    const got = h.get(5, "a")!;
    expect(got.vx).toBe(3.3);
    expect(head(got).y).toBeCloseTo(HITBOX.headOffsetCrouch + CROUCH_WALK_RISE, 3);
  });
});
