# HALOGEN — Architecture

HALOGEN is an original browser arena FPS. Visual identity: a decommissioned
foundry at dusk, lit by warm sodium/halogen lamps with teal signal accents;
stylised low-poly "synth" combatants; clean, angular, premium UI.

## Guiding principle: one simulation, many hosts

All gameplay rules live in `packages/shared` as a deterministic, fixed-tick
simulation (`GameWorld`). It never touches the DOM, Three.js or sockets.

| Host                      | Runs `GameWorld` | Transport              |
|---------------------------|------------------|------------------------|
| Single-player (phase 1)   | in the browser   | `LocalSession` (in-process) |
| Multiplayer               | on the Node server (`ArenaRoom`) + a 1-player prediction copy in the browser | `NetworkSession` over Colyseus WebSocket |

The client only produces `InputCommand`s and renders `WorldSnapshot`s +
`GameEvent`s. Because single-player already talks to the simulation through the
same `Session` interface the network will use, multiplayer is a transport swap
plus prediction/reconciliation — not a rewrite.

```
            ┌──────────────── packages/shared ────────────────┐
            │ constants · protocol · weapons · maps (data)     │
            │ sim/GameWorld ── Movement (Rapier KCC)           │
            │               ── Weapons state machine           │
            │               ── Hitscan (map rays + hitboxes)   │
            │               ── LagHistory (rewind buffer)      │
            │               ── BotBrain + NavGraph             │
            └───────────────▲───────────────────▲──────────────┘
                            │                   │
        apps/client (Vite)  │                   │  apps/server (Node)
  Input → InputCommand ─────┤                   ├── ArenaRoom (Colyseus)
  LocalSession ── GameWorld ┘                   │   60 Hz sim, 20 Hz patches
  Render (Three.js) ← WorldSnapshot + GameEvent │   schema-synced player state
  UI (DOM) ← HUD model                          │   events as messages
```

## Simulation (`packages/shared/src/sim`)

* **Fixed tick:** 60 Hz (`TICK_RATE`). Each tick consumes one `InputCommand`
  per player. The render loop interpolates between the last two snapshots.
* **Physics:** Rapier3D (`@dimforge/rapier3d-compat`, WASM, works in browser
  and Node). The map is pure data (`MapDef`: oriented boxes, spawns, nav nodes)
  converted into static cuboid colliders by `PhysicsWorld`. Players are
  parentless capsule colliders driven by Rapier's `KinematicCharacterController`
  (autostep, slope limits, snap-to-ground). Players do not collide with each
  other (collision groups) — keeps prediction simple and avoids body-blocking.
* **Movement:** acceleration/friction model with walk, sprint, crouch, slide,
  jump, air control. View angles are client-owned and sent every command.
* **Weapons:** data-driven defs (`weapons.ts`). Per-weapon state machine:
  cooldown, magazine, reload, draw/holster, ADS, spread bloom, recoil pattern.
  Spread uses a seeded hash RNG keyed by `(playerSeed, shotIndex)` so a client
  can reproduce server tracers exactly.
* **Hit detection:** hitscan. Map occlusion via Rapier ray cast filtered to the
  map group; players via analytic head-sphere + body-capsule tests. Every tick
  player hitboxes are written to `LagHistory`; the server rewinds targets to
  the tick the shooter actually saw (multiplayer lag compensation).
* **Match rules:** free-for-all, kill or time limit, health regen after a
  delay, respawn timer, spawn selection maximises distance from enemies.
* **Bots:** `BotBrain` produces ordinary `InputCommand`s (so bots obey the same
  rules as humans) using a nav graph auto-linked at load time, line-of-sight
  checks, reaction time and difficulty-scaled aim error.

## Client (`apps/client`)

* `core/` — fixed-step loop, input (pointer lock, rebindable keys, per-tick
  edge latching so sub-tick clicks are never lost), persisted settings.
* `session/` — `Session` interface + `LocalSession`.
* `render/` — renderer & post-processing (quality presets), procedural
  textures, sky + PMREM environment, merged static map geometry, avatars,
  first-person viewmodels, pooled effects (tracers, impacts, sparks, flashes).
* `audio/` — procedural WebAudio SFX with spatial panning (no binary assets).
* `ui/` — DOM UI (menus, HUD, scoreboard, settings, death/results screens)
  driven by a single design-token stylesheet.
* `game/ClientGame.ts` — glue: input → session → render/HUD/audio.

## Server (`apps/server`)

Colyseus 0.18 (`@colyseus/core` + `@colyseus/ws-transport` + schema v5).
`ArenaRoom` hosts the shared `GameWorld` at 60 Hz, accepts batched input
commands, syncs compact player state through schema delta patches at 20 Hz and
broadcasts gameplay events as messages. Bots fill empty slots.

## Networking

See [NETWORKING.md](NETWORKING.md) — prediction/reconciliation, interpolation,
lag compensation, validation, bandwidth and lobby design, with measured numbers.
