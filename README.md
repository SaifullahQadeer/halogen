# HALOGEN

Original browser arena FPS: Three.js rendering, Rapier physics, one
deterministic shared simulation, and a Colyseus server that runs that same
simulation authoritatively for online play.

**Status:** Phase 2 — online multiplayer (lobbies, prediction, interpolation,
lag compensation) on top of the phase-1 single-player game.
Docs: [architecture](docs/ARCHITECTURE.md) · [networking](docs/NETWORKING.md) ·
[roadmap](docs/ROADMAP.md).

## Run

```bash
npm install
npm run dev:server   # game server → ws://localhost:2567
npm run dev          # client → http://localhost:5173
```

Open the client in two or more browser windows → **Online** → *Quick play*,
*Create arena*, or *Join* from the live list. Offline play vs bots is under
**Play**. Simulate lag with `HALOGEN_LATENCY=120 npm run dev:server`
(round-trip ms). Other machines on the LAN can join by entering
`ws://<your-ip>:2567` in the lobby's Server field.

Requires a desktop browser with WebGL2, WebAssembly and pointer lock.

## Verify

```bash
npm run typecheck     # strict TS across shared / client / server
npm test              # simulation + prediction/rewind unit tests
npm run smoke:server  # 2 real client sessions vs the server
npm run test:net      # 10 clients @120 ms RTT, drop/reconnect, match cycle
npm run nettest -w @halogen/server -- 12 200 15   # custom: clients, RTT ms, seconds
npm run build         # production client bundle → apps/client/dist
```

## Layout

| Path | Contents |
|------|----------|
| `packages/shared` | Constants, protocol, weapons, map data, `GameWorld` sim (movement, hitscan, lag history, match rules, prediction step), net packing, nav graph + bots |
| `apps/client` | Renderer & presets, procedural art, viewmodels, avatars, effects, WebAudio, DOM UI, `LocalSession`, `NetworkSession`, lobby |
| `apps/server` | Colyseus 0.18 `ArenaRoom` + `LobbyRoom`, integration/load tests |

## Controls (rebindable in Settings → Controls)

WASD move · Mouse aim · LMB fire · RMB aim · Space jump · Shift sprint ·
C crouch (while sprinting: slide) · R reload · 1/2/Q/wheel switch weapon ·
Tab scoreboard · Esc menu.

## Dev hooks

`npm run dev` builds expose `window.__halogen` (`deploy()`, `quickOnline()`,
`advance(seconds)`, `game.debugStart()`) so matches can be driven in automated
browsers that refuse pointer lock. Not present in production builds.
