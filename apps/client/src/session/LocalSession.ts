import {
  BotManager,
  GameWorld,
  PLAYER_COLORS,
  type GameEvent,
  type InputCommand,
  type Loadout,
  type MatchSettings,
  type WorldSnapshot,
} from "@halogen/shared";
import type { Session } from "./Session";

/** Single-player host: authoritative GameWorld + bots, in the browser. */
export class LocalSession implements Session {
  readonly localId = "local";
  readonly canPause = true;
  readonly online = false;
  readonly title = "Offline vs bots";
  private readonly world: GameWorld;
  private readonly bots: BotManager;
  private readonly inputs = new Map<string, InputCommand>();

  constructor(
    readonly settings: MatchSettings,
    playerName: string,
    loadout: Loadout,
  ) {
    this.world = new GameWorld(settings, (Date.now() & 0xffff) + 1);
    this.world.addPlayer({ id: this.localId, name: playerName || "Operator", isBot: false, loadout, color: PLAYER_COLORS[0] });
    this.bots = new BotManager(this.world, settings.botDifficulty, (Date.now() >>> 4) & 0xffff);
    for (let i = 0; i < settings.botCount; i++) this.bots.addBot(PLAYER_COLORS[(i + 1) % PLAYER_COLORS.length]);
  }

  get map() {
    return this.world.map;
  }

  get physics() {
    return this.world.physics;
  }

  tick(cmd: InputCommand): GameEvent[] {
    this.inputs.clear();
    for (const [id, c] of this.bots.think()) this.inputs.set(id, c);
    this.inputs.set(this.localId, cmd);
    const events = this.world.step(this.inputs);
    this.bots.observe(events);
    return events;
  }

  snapshot(): WorldSnapshot {
    return this.world.snapshot();
  }

  setLoadout(l: Loadout) {
    this.world.requestLoadout(this.localId, l);
  }

  dispose() {
    this.world.dispose();
  }
}
