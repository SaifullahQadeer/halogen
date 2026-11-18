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
(round-trip ms).

Requires a desktop browser with WebGL2, WebAssembly and pointer lock.

## Play on your local network

One machine hosts; everyone on the same Wi-Fi / LAN plays in their browser.

```bash
npm run host      # builds the client, then serves game + server on port 2567
```

The server prints the address to share, e.g.
`Friends on your network: open http://192.168.1.24:2567`. Friends open that
URL (nothing to install), go **Online**, and see who is in the lobby and
who is in each arena. The host can play from the same machine at
`http://localhost:2567`.

* **Firewall (Windows):** the first time, Windows asks whether Node.js may
  accept connections: allow it on **Private** networks. If friends still
  can't connect, make sure the Wi-Fi profile is *Private* (Settings › Network ›
  Wi-Fi › your network), or add a rule once from an administrator terminal:
  `netsh advfirewall firewall add rule name="HALOGEN" dir=in action=allow protocol=TCP localport=2567 profile=private`
  (add `5173` too for `npm run dev:lan`).
* Everyone must be on the same network. Guest Wi-Fi with "client isolation"
  blocks device-to-device traffic; a phone hotspot works.
* Developing with friends: `npm run dev:lan` runs Vite on the LAN
  (`http://<your-ip>:5173`, hot reload) plus the game server in watch mode.
* `PORT=<n>` changes the port, `HOST=127.0.0.1` keeps the server local-only
  (PowerShell: `$env:PORT=3000; npm run host`; cmd: `set PORT=3000 && npm run host`).

## Verify

```bash
npm run typecheck     # strict TS across shared / client / server
npm test              # simulation + prediction/rewind unit tests
npm run smoke:server  # 2 real client sessions vs the server
npm run test:net      # 10 clients @120 ms RTT, drop/reconnect, match cycle
npm run test:lan      # LAN hosting: /__halogen/info, static client, presence, members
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
