# HALOGEN — Networking

Server-authoritative FFA over Colyseus 0.18 (WebSocket). The server runs the
same `GameWorld` used offline; clients send intent, never results.

```
 client (60 Hz)                                   server ArenaRoom (60 Hz)
 ───────────────                                  ────────────────────────
 InputCommand{seq,move,yaw,pitch,buttons,slot,viewTick}
   ├─ predicted locally (1-player GameWorld) ──┐
   └─ batched every 2 ticks, last 3 cmds ─────►│ sanitize → per-seat queue
                                               │ jitter cushion (1 cmd)
                                               │ 1 cmd = 1 tick (2 when behind)
                                               │ GameWorld.step → LagHistory
  ◄── Msg.Self (owner only, 60 Hz) ────────────┤ exact authoritative state + ack
  ◄── schema patch (all, 60 Hz, int16) ────────┤ public player view
  ◄── Msg.Event batches (30 Hz, filtered) ─────┤ shots / damage / kills / spawns
```

## Local player: prediction + reconciliation
* `NetworkSession` owns a one-player `GameWorld` and calls `predictTick()` with
  each command immediately — movement, weapons, ammo, reloads, recoil and
  shot spread (seeded) are identical to the server's.
* On every `Msg.Self` it applies the acknowledged state (`applySelf`) and
  replays unacknowledged commands. The positional difference is folded into a
  visual offset that decays over ~100 ms, so corrections never snap.
* The server processes **every command exactly once** (usercmd model). It
  never re-runs a stale input when a packet is late — the player is held for
  that tick instead — so prediction stays in lock-step. Measured: 0–0.03
  corrections/s per client from 0 to 200 ms RTT.
* Input cushion: after the queue runs dry the server waits for 1 command
  (`JITTER_CUSHION`) before consuming again. A starved tick (nothing queued)
  holds the player exactly as their last real command left them: no neutral or
  repeated input is injected, since either would desync the client's
  prediction. Late commands are then caught up in order (2 per tick when more
  than 4 are queued); past 10 queued, the oldest are dropped but their
  Fire/Reload/FireMode/Slide presses carry over to the next command.
* Same-tick trades: every shot of a tick is traced against the same world
  state and the damage is applied only after all players have fired, so two
  players who shoot each other in the same tick can both die (not decided by
  join order).
* Accuracy while airborne (`spread.air`) starts only after `AIR_SPREAD_DELAY`
  (4.5 ticks of `airTime`, already in the self state), so a flickering
  `grounded` on steps or ramps does not change the spread.

## Remote players: interpolation
* Every schema patch is captured with its server tick. A smoothed clock
  estimates the newest server tick; remote players render `interpTicks` (3 =
  50 ms; patches arrive every tick, `NET.patchMs` 16) behind it, plus an adaptive extra when the buffer runs dry.
* Teleports (respawns) and life-state changes are never blended.

## Lag compensation & shot validation
* Every command carries `viewTick` — the (fractional) server tick the client
  was rendering remote players at when it fired.
* The server keeps a 1 s hitbox history and rewinds targets to `viewTick`,
  interpolating between recorded ticks. The rewind is clamped to 400 ms
  (`MAX_REWIND_TICKS`) whatever the client claims.
* Fire rate, ammo, reload, draw time, spread and the shooter's eye position
  are all server-side; clients cannot report hits, only aim.
* Inputs are clamped (move axes, pitch, button mask, slot), sequence-checked
  and rate-limited (100 cmds/s); malformed payloads are dropped.
* Verified by `net-test`: marksmen aiming at the *rendered* position of moving
  targets register 100% of shots at 200 ms RTT.

## Bandwidth (12 players, measured)
* Public state: quantised int16 position/velocity (cm), angles (1e-4 rad),
  delta-encoded → only changed fields are sent.
* Owner state only to its owner; damage/assist only to attacker & victim;
  predicted event types (own shots, reloads, jumps) never echoed back.
* ≈ 12–13 KiB/s downstream per client (p95 ≈ 16–18) at the 60 Hz patch rate (was ≈ 8–10 at 30 Hz); server tick ≈ 0.6–1 ms avg.

## Lobby
* `HalogenLobby` (extends Colyseus' `LobbyRoom`) + `enableRealtimeListing()`:
  the room list is pushed live (`rooms` / `+` / `-`).
* Presence: the lobby keeps a `PresenceEntry` (`id`, `name`, `since`) per
  client in the menus. Join options `{ name }` (sanitised like callsigns, max
  16 chars, default "Operator"); rename with message `name` `{ name }`. The
  full list goes out as `presence` on every join, leave and rename.
* Arenas publish `RoomMeta` (name, humans/bots, limits, difficulty, phase) plus
  `members` (humans: name + team colour). Updates are coalesced over 100 ms,
  skipped when unchanged, and re-checked once a second.
* Quick play (`joinOrCreate`), create with options, join from list or by code.
* Bots fill empty slots and step aside as humans join (max 12 combatants,
  2–12 humans per arena).
* Disconnects hold the seat for 10 s (`allowReconnection`); the SDK
  reconnects automatically and the HUD shows a reconnecting banner.
* Matches end on kill/time limit → 12 s intermission with results → the room
  restarts the match in place.

## Play on your local network
* `npm run host` builds the client and starts the server (`--production`).
  One port (default 2567) carries everything: the built client
  (`apps/client/dist`, static handler in `apps/server/src/http/static.ts`),
  Colyseus matchmaking (`/matchmake/*`), WebSockets and `GET /__halogen/info`
  (`ServerInfo`: host name, port, a `http://<lan-ip>:<port>/` URL per
  non-internal IPv4 interface, version, `clientServed`; CORS `*` so the Vite dev
  client can read it). Friends open the printed `http://<lan-ip>:2567`.
* Browsers can't broadcast or use mDNS, so there is no auto-discovery: the host
  shares the address the server prints (and `/__halogen/info` lists).
* The server listens on all interfaces (`HOST` overrides, `PORT` sets the
  port). Windows Firewall must allow Node.js on Private networks (see README).
* Static serving: GET/HEAD only, no traversal or dot-files, hashed `/assets/*`
  cached for a year, `index.html` no-cache, other files revalidate by ETag;
  text files (JS/CSS/JSON/WASM/SVG) are gzipped once and cached in memory.
  Navigations to unknown paths fall back to `index.html`; other misses 404.
  Without a build, `/` shows a page telling the host to run `npm run build`.
* `npm run dev:lan`: Vite with `--host` (friends open `http://<lan-ip>:5173`)
  plus the server in watch mode (`scripts/dev-lan.mjs`, no extra dependencies).
* Latency: home Wi-Fi is typically 2–10 ms RTT (wired ≈ 1 ms), so
  prediction corrections stay near zero and the felt delay is dominated by the
  fixed interpolation buffer (`NET.interpTicks`), the same for everyone. Busy
  2.4 GHz Wi-Fi adds jitter, which the jitter cushion and input redundancy
  absorb; a cable or 5 GHz helps the most. The host's server tick costs ≈ 0.3 ms,
  so hosting and playing on the same machine is fine; the host's own frame
  rate depends only on its GPU, as offline.

## Testing
```bash
npm run smoke:server                         # 2 clients, quick
npm run nettest -w @halogen/server -- 12 200 15   # 12 clients, 200 ms RTT, 15 s
npm run test:lan                             # LAN hosting, presence, members
```
`net-test` drives real `NetworkSession`s headlessly and asserts roster/kill
replication, interpolation error vs the server's rewind pose, prediction
corrections, lag-compensated hit registration, bandwidth and tick cost.
Set `HALOGEN_LATENCY=<ms>` on `npm run dev:server` to play with simulated lag.
