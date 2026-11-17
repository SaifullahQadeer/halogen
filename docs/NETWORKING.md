# HALOGEN — Networking

Server-authoritative FFA over Colyseus 0.18 (WebSocket). The server runs the
same `GameWorld` used offline; clients send intent, never results.

```
 client (60 Hz)                                   server ArenaRoom (60 Hz)
 ───────────────                                  ────────────────────────
 InputCommand{seq,move,yaw,pitch,buttons,slot,viewTick}
   ├─ predicted locally (1-player GameWorld) ──┐
   └─ batched every 2 ticks, last 3 cmds ─────►│ sanitize → per-seat queue
                                               │ jitter cushion (2 cmds)
                                               │ 1 cmd = 1 tick (2 when behind)
                                               │ GameWorld.step → LagHistory
  ◄── Msg.Self (owner only, 20 Hz) ────────────┤ exact authoritative state + ack
  ◄── schema patch (all, 20 Hz, int16) ────────┤ public player view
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

## Remote players: interpolation
* Every schema patch is captured with its server tick. A smoothed clock
  estimates the newest server tick; remote players render `interpTicks` (6 =
  100 ms) behind it, plus an adaptive extra when the buffer runs dry.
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
* ≈ 8–10 KiB/s downstream per client; server tick ≈ 0.7 ms avg.

## Lobby
* `LobbyRoom` + `enableRealtimeListing()`: the room list is pushed live.
* Arenas publish `RoomMeta` (name, humans/bots, limits, difficulty, phase).
* Quick play (`joinOrCreate`), create with options, join from list or by code.
* Bots fill empty slots and step aside as humans join (max 12 combatants,
  2–12 humans per arena).
* Disconnects hold the seat for 10 s (`allowReconnection`); the SDK
  reconnects automatically and the HUD shows a reconnecting banner.
* Matches end on kill/time limit → 12 s intermission with results → the room
  restarts the match in place.

## Testing
```bash
npm run smoke:server                         # 2 clients, quick
npm run nettest -w @halogen/server -- 12 200 15   # 12 clients, 200 ms RTT, 15 s
```
`net-test` drives real `NetworkSession`s headlessly and asserts roster/kill
replication, interpolation error vs the server's rewind pose, prediction
corrections, lag-compensated hit registration, bandwidth and tick cost.
Set `HALOGEN_LATENCY=<ms>` on `npm run dev:server` to play with simulated lag.
