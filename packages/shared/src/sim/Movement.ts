import { Btn, type InputCommand } from "../protocol";
import { NORMAL_RULES, type Rules } from "../rules";
import { COLLIDE_PLAYER, MOVE, PLAYER } from "../constants";
import { clamp, DEG } from "../math";
import type { PhysicsWorld } from "./PhysicsWorld";
import type { SimPlayer } from "./SimPlayer";

export type MoveEvent = "jump" | "land" | "slide";

const PITCH_LIMIT = 88 * DEG;
const desired = { x: 0, y: 0, z: 0 };
const center = { x: 0, y: 0, z: 0 };

export const capsuleHalfHeight = (crouch: number) => {
  const h = PLAYER.standHeight + (PLAYER.crouchHeight - PLAYER.standHeight) * crouch;
  return h / 2 - PLAYER.radius;
};

/** Place a player's capsule collider so its bottom sits at `p.pos`. */
export const syncCollider = (p: SimPlayer) => {
  const hh = capsuleHalfHeight(p.crouch);
  p.collider.setHalfHeight(hh);
  center.x = p.pos.x;
  center.y = p.pos.y + hh + PLAYER.radius;
  center.z = p.pos.z;
  p.collider.setTranslation(center);
};

export const horizontalSpeed = (p: SimPlayer) => Math.hypot(p.vel.x, p.vel.z);

/**
 * Advance one player's kinematics by one fixed tick. Pure function of
 * (state, command, map) so it can run identically for client prediction.
 */
export function simulateMovement(
  p: SimPlayer,
  cmd: InputCommand,
  pressed: number,
  dt: number,
  phys: PhysicsWorld,
  emit: (e: MoveEvent, value?: number) => void,
  rules: Rules = NORMAL_RULES,
): void {
  const slideCooldown = MOVE.slideCooldown * Math.max(0, rules.slideDelay);
  p.yaw = cmd.yaw;
  p.pitch = clamp(cmd.pitch, -PITCH_LIMIT, PITCH_LIMIT);

  const held = cmd.buttons;
  let mx = clamp(cmd.moveX, -1, 1);
  let mz = clamp(cmd.moveZ, -1, 1);
  const mlen = Math.hypot(mx, mz);
  if (mlen > 1) {
    mx /= mlen;
    mz /= mlen;
  }
  const sy = Math.sin(p.yaw),
    cy = Math.cos(p.yaw);
  // forward = (-sin, 0, -cos), right = (cos, 0, -sin)
  let wishX = -sy * mz + cy * mx;
  let wishZ = -cy * mz - sy * mx;
  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1e-4) {
    wishX /= wishLen;
    wishZ /= wishLen;
  }
  const crouchHeld = (held & Btn.Crouch) !== 0;
  const firing = (held & Btn.Fire) !== 0;

  // Sprint: forward only, not while crouched/aiming/firing. Air keeps state.
  const sprintReq = (held & Btn.Sprint) !== 0 && mz > 0.3 && !crouchHeld && p.ads < 0.3 && !firing;
  p.sprinting = sprintReq && (p.grounded || p.sprinting);

  // Slide (DEADSHOT rules): the Slide key (Shift) dashes the way the movement keys point, on the ground, not
  // while aiming and not with no direction held; crouch tapped while sprinting fast still slides (bots).
  // The cooldown only runs on the ground, so after a jump out of a slide it starts on landing.
  if (p.grounded) p.slideCooldown = Math.max(0, p.slideCooldown - dt);
  let speed = horizontalSpeed(p);
  const dash = rules.slideDelay >= 0 && (pressed & Btn.Slide) !== 0 && wishLen > 1e-4 && p.ads < 0.5;
  const crouchSlide = rules.slideDelay >= 0 && (pressed & Btn.Crouch) !== 0 && (held & Btn.Sprint) !== 0 && speed > MOVE.walkSpeed * 0.85;
  if (!p.sliding && p.grounded && p.slideCooldown <= 0 && (dash || crouchSlide)) {
    p.sliding = true;
    p.slideTime = MOVE.slideDuration;
    const v = Math.max(speed, MOVE.slideSpeed);
    if (dash) {
      p.vel.x = wishX * v;
      p.vel.z = wishZ * v;
    } else {
      const boost = v / (speed || 1);
      p.vel.x *= boost;
      p.vel.z *= boost;
    }
    p.sprinting = false;
    emit("slide");
  }
  if (p.sliding) {
    p.slideTime -= dt;
    speed = horizontalSpeed(p);
    if (p.slideTime <= 0 || speed < MOVE.crouchSpeed) {
      p.sliding = false;
      p.slideCooldown = slideCooldown;
    }
  }

  // Crouch blend with headroom check when standing up.
  const crouchTarget = crouchHeld || p.sliding ? 1 : 0;
  if (crouchTarget < p.crouch) {
    if (phys.canStand(p.pos)) p.crouch = Math.max(crouchTarget, p.crouch - MOVE.crouchRate * dt);
  } else if (crouchTarget > p.crouch) {
    p.crouch = Math.min(crouchTarget, p.crouch + MOVE.crouchRate * dt);
  }

  // Target speed.
  let maxSpeed: number = p.sprinting ? MOVE.sprintSpeed : MOVE.walkSpeed;
  maxSpeed += (MOVE.adsSpeed - maxSpeed) * p.ads;
  maxSpeed += (MOVE.crouchSpeed - maxSpeed) * p.crouch;
  maxSpeed *= p.weapon.moveSpeedScale * rules.moveSpeed;
  const wishSpeed = wishLen > 1e-4 ? maxSpeed * Math.min(1, mlen) : 0;

  if (p.sliding) {
    // Low friction glide with light steering that can't add speed.
    speed = horizontalSpeed(p);
    const newSpeed = Math.max(0, speed - MOVE.slideFriction * dt * Math.max(speed, 4));
    const k = speed > 0 ? newSpeed / speed : 0;
    p.vel.x *= k;
    p.vel.z *= k;
    if (wishLen > 1e-4) {
      const before = horizontalSpeed(p);
      p.vel.x += wishX * 5 * dt;
      p.vel.z += wishZ * 5 * dt;
      const after = horizontalSpeed(p);
      if (after > before && after > 0) {
        p.vel.x *= before / after;
        p.vel.z *= before / after;
      }
    }
  } else if (p.grounded) {
    // Friction.
    speed = horizontalSpeed(p);
    if (speed > 0) {
      const drop = Math.max(speed, 2) * MOVE.friction * dt;
      const k = Math.max(0, speed - drop) / speed;
      p.vel.x *= k;
      p.vel.z *= k;
    }
    accelerate(p, wishX, wishZ, wishSpeed, MOVE.groundAccel * dt);
  } else {
    // Air control that can't exceed max(previous speed, wish speed).
    const before = horizontalSpeed(p);
    accelerate(p, wishX, wishZ, wishSpeed, MOVE.airAccel * dt);
    const after = horizontalSpeed(p);
    const cap = Math.max(before, wishSpeed);
    if (after > cap && after > 0) {
      p.vel.x *= cap / after;
      p.vel.z *= cap / after;
    }
  }

  // Jumping (buffered + coyote time).
  if ((pressed & Btn.Jump) !== 0) p.jumpBuffer = MOVE.jumpBuffer;
  else p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);
  const canJump = p.grounded || p.airTime < MOVE.coyoteTime;
  let jumped = false;
  if (p.jumpBuffer > 0 && canJump && p.vel.y <= 0.5) {
    p.vel.y = MOVE.jumpVelocity * rules.jumpHeight;
    p.jumpBuffer = 0;
    p.airTime = MOVE.coyoteTime + 1;
    p.grounded = false;
    jumped = true;
    if (p.sliding) {
      p.sliding = false;
      p.slideCooldown = slideCooldown;
    }
    emit("jump");
  }
  p.vel.y = Math.max(-MOVE.maxFallSpeed, p.vel.y - MOVE.gravity * rules.gravity * dt);

  // Collide & slide against the map with Rapier's character controller.
  syncCollider(p);
  desired.x = p.vel.x * dt;
  // Grounded and not jumping: no push into the floor (snap-to-ground keeps the feet down on
  // slopes and steps). Driving the capsule into the floor every tick made the controller
  // report occasional zero moves, felt as stutter while running.
  desired.y = p.grounded && !jumped && p.vel.y <= 0 ? 0 : p.vel.y * dt;
  desired.z = p.vel.z * dt;
  const c = phys.controller;
  if (jumped) c.disableSnapToGround();
  c.computeColliderMovement(p.collider, desired, undefined, COLLIDE_PLAYER);
  if (jumped) c.enableSnapToGround(0.35);
  const moved = c.computedMovement();
  const wasGrounded = p.grounded;
  const fallSpeed = -p.vel.y;
  p.grounded = c.computedGrounded() && !jumped;
  p.pos.x += moved.x;
  p.pos.y += moved.y;
  p.pos.z += moved.z;
  syncCollider(p);

  // Reconcile velocity with what actually happened (walls, ceilings, floors).
  if (dt > 0) {
    const ax = moved.x / dt,
      az = moved.z / dt;
    const want = Math.hypot(p.vel.x, p.vel.z);
    const got = Math.hypot(ax, az);
    if (got < want - 1e-3) {
      p.vel.x = ax;
      p.vel.z = az;
    }
    if (p.vel.y > 0 && moved.y < desired.y * 0.5) p.vel.y = 0; // head bump
  }
  if (p.grounded) {
    if (p.vel.y < 0) p.vel.y = 0;
    if (!wasGrounded && p.airTime > 0.2) emit("land", fallSpeed);
    p.airTime = 0;
  } else {
    p.airTime += dt;
  }
}

function accelerate(p: SimPlayer, wx: number, wz: number, wishSpeed: number, accel: number) {
  if (wishSpeed <= 0) return;
  const current = p.vel.x * wx + p.vel.z * wz;
  const add = wishSpeed - current;
  if (add <= 0) return;
  const a = Math.min(accel * Math.max(1, wishSpeed / MOVE.walkSpeed), add);
  p.vel.x += wx * a;
  p.vel.z += wz * a;
}
