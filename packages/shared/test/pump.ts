import { TICK_DT, WEAPONS } from "../src";

/**
 * The old pump-gun numbers (shell-by-shell reload), applied to the Breaker for the duration of `fn`.
 * No shipped gun is tube-fed any more (the Breaker is a double-barrel), but the shell-reload mechanism is
 * generic simulation code, so its tests run it on a temporarily re-dressed weapon.
 */
export const asPumpGun = <R,>(fn: () => R): R => {
  const def = WEAPONS.breaker;
  const saved = { magSize: def.magSize, reloadTime: def.reloadTime, fireInterval: def.fireInterval, burst: def.burst, shellReload: def.shellReload };
  const t = (n: number) => n * TICK_DT;
  Object.assign(def, {
    magSize: 8,
    fireInterval: t(45),
    burst: { count: 1, interval: t(45), delay: t(45) },
    reloadTime: t(21) + 7 * t(27) + t(18),
    shellReload: { start: t(21), perShell: t(27), end: t(18), interrupt: t(12) },
  });
  try {
    return fn();
  } finally {
    Object.assign(def, saved);
  }
};
