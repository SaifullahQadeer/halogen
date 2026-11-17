# HALOGEN — Development Roadmap

Each system is built and verified (tests or in-browser play) before the next.

## Phase 1 — Foundation + single-player prototype ✅

| System | Verified by |
|--------|-------------|
| Monorepo, strict TS, Vitest | `npm run typecheck`, `npm test` |
| Shared sim: map → Rapier, movement (walk/sprint/crouch/slide/jump), weapons, hitscan + hitboxes, damage/death/respawn/regen, match rules, lag history | 19 unit tests |
| Bots: auto nav graph (~980 nodes), combat AI, 3 difficulties | unit test + `npm run bench:sim` |
| Rendering: procedural PBR materials, sky/fog/PMREM, shadows, merged map, avatars, viewmodels, pooled effects, 3 quality presets + GPU auto-detect | in-browser, frame-time profiling on Intel HD 630 |
| UI: menu, match setup, loadout, HUD, dynamic crosshair, hit markers, kill feed, damage arcs, scoreboard, pause, settings (rebinding), death, results | in-browser |
| Server: Colyseus `ArenaRoom` running `GameWorld`, input validation/rate limit, schema sync, event batching | `npm run smoke:server` |

Measured on the dev machine (Intel HD 630, 1024×768): Balanced ≈ 12 ms/frame
GPU, Performance ≈ 7 ms, sim ≈ 0.2–0.3 ms/tick with 8 bots.

## Phase 2 — Online multiplayer ✅

| System | Verified by |
|--------|-------------|
| `NetworkSession`: prediction with a 1-player `GameWorld`, reconcile + replay, smoothed corrections | parity unit tests; 0–0.03 corrections/s @ 0–200 ms (`net-test`) |
| Remote interpolation (100 ms + adaptive), server-clock estimate | p50 0.4–0.7 cm vs server rewind pose |
| Lag compensation: fractional `viewTick`, 400 ms cap | unit test; 100% marksman hit registration @ 200 ms RTT |
| Server: usercmd model + jitter cushion, input validation & rate limits, per-client event filtering, int16 schema | 12 clients ≈ 8–10 KiB/s each, 0.7 ms/tick |
| Lobby: realtime room list, quick play, create (name/players/bots/limits), join by list or code | browser sessions |
| Names (deduped), scoreboard with ping, join/leave feed, death/respawn across clients | browser sessions + `net-test` |
| Drop → 10 s seat hold → auto-reconnect | `test:reconnect` |
| Match end → 12 s intermission → in-place restart | `test:cycle` + browser |

Next hardening: per-client view-angle sanity, AFK kick, binary input packing,
region/server list, persistent accounts.

## Phase 3 — Content & polish

Team modes (TDM / control), parties & invites, spectator/killcam,
additional maps, more weapons/attachments, progression, GLTF art pass
(KTX2 textures, LODs).
