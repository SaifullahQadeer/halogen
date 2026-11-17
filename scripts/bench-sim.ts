import { BotManager, DEFAULT_MATCH, GameWorld, initPhysics, PLAYER_COLORS, TICK_RATE } from "../packages/shared/src/index.ts";
await initPhysics();
for (const diff of ["easy", "normal", "hard"] as const) {
  const w = new GameWorld({ ...DEFAULT_MATCH, timeLimit: 0, killLimit: 999 }, 3);
  const t0 = performance.now();
  const bots = new BotManager(w, diff, 5);
  const tNav = performance.now() - t0;
  for (let i = 0; i < 8; i++) bots.addBot(PLAYER_COLORS[i]);
  let kills = 0, shots = 0, hs = 0;
  const t1 = performance.now();
  const ticks = TICK_RATE * 120;
  for (let t = 0; t < ticks; t++) {
    const ev = w.step(bots.think());
    bots.observe(ev);
    for (const e of ev) { if (e.type === "kill") { kills++; if (e.headshot) hs++; } if (e.type === "shot") shots++; }
  }
  const per = (performance.now() - t1) / ticks;
  const acc = [...w.players.values()].reduce((a, p) => a + p.shotsHit, 0) / Math.max(1, [...w.players.values()].reduce((a, p) => a + p.shotsFired, 0));
  console.log(diff, { navNodes: bots.nav.nodes.length, navMs: tNav.toFixed(0), msPerTick: per.toFixed(3), kills, hs, shots, acc: acc.toFixed(2) });
}
