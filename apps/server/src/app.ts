import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { initPhysics } from "@halogen/shared";
import { getProfiles, handleApi } from "./http/accounts";
import { serverInfo } from "./http/info";
import { createStaticHandler } from "./http/static";
import { ArenaRoom } from "./rooms/ArenaRoom";
import { HalogenLobby } from "./rooms/HalogenLobby";

const here = path.dirname(fileURLToPath(import.meta.url));
/** Built client (Vite output); override with HALOGEN_CLIENT_DIR. */
export const DEFAULT_CLIENT_DIR = path.resolve(here, "../../client/dist");

const CORS_HEADERS = [
  "Access-Control-Allow-Origin",
  "Access-Control-Allow-Credentials",
  "Access-Control-Allow-Headers",
  "Access-Control-Allow-Methods",
  "Access-Control-Max-Age",
];

export interface GameServerOptions {
  /** Directory of the built client to serve over HTTP (default apps/client/dist). */
  clientDir?: string;
  /** Serve the client at all (default true; HALOGEN_SERVE_CLIENT=0 turns it off). */
  serveClient?: boolean;
}

/**
 * Build (but don't start) the game server. Used by the entrypoint and tests.
 *
 * One port carries everything: WebSocket rooms, Colyseus matchmaking
 * (/matchmake/*), GET /__halogen/info and the built game client, so a friend on
 * the LAN only opens http://<host-ip>:2567/.
 */
export const createGameServer = async (opts: GameServerOptions = {}) => {
  await initPhysics();
  const httpServer = http.createServer();
  // Lower latency for the small, frequent WebSocket frames.
  httpServer.on("connection", (socket) => socket.setNoDelay(true));
  const profiles = getProfiles();
  const googleClientId = process.env.GOOGLE_CLIENT_ID ?? "";
  const serveClient = opts.serveClient ?? process.env.HALOGEN_SERVE_CLIENT !== "0";
  const statics = createStaticHandler(opts.clientDir ?? process.env.HALOGEN_CLIENT_DIR ?? DEFAULT_CLIENT_DIR);

  const portOf = () => {
    const a = httpServer.address();
    return a && typeof a === "object" ? a.port : 0;
  };

  /**
   * Colyseus' request listener stamps its matchmaking CORS headers (reflected
   * Origin + Allow-Credentials) on every response before routing. Only the
   * matchmaker needs them: the game client is same-origin and /__halogen/info
   * sets its own plain "*".
   */
  const stripColyseusCors = (res: ServerResponse) => {
    for (const h of CORS_HEADERS) res.removeHeader(h);
  };

  /** Runs after Colyseus' own routes (matchmaking, healthcheck) found no match. */
  const halogenHttp = (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
    const urlPath = (req.url ?? "/").split("?")[0];
    stripColyseusCors(res);
    if (handleApi(req, res, urlPath, { store: profiles, googleClientId })) return;
    if (urlPath === "/__halogen/info") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.statusCode = 405;
        res.setHeader("Allow", "GET, HEAD");
        res.end();
        return;
      }
      const body = Buffer.from(JSON.stringify(serverInfo(portOf(), serveClient && statics.hasClient())));
      res.statusCode = 200;
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Length", body.length);
      res.setHeader("Cache-Control", "no-store");
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    if (!serveClient) return next();
    statics(req, res).then(
      (handled) => (handled ? undefined : next()),
      (err) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end("Internal error");
        } else res.destroy();
        console.error("[halogen] static handler error", err);
      },
    );
  };

  const server = new Server({
    transport: new WebSocketTransport({ server: httpServer, pingInterval: 5000, pingMaxRetries: 3 }),
    greet: false,
    // Colyseus routes its own endpoints first and hands everything else to this app.
    express: (app: { use(fn: typeof halogenHttp): unknown; disable?(setting: string): unknown }) => {
      app.disable?.("x-powered-by");
      app.use(halogenHttp);
    },
  });
  // Lobby clients receive a live, push-updated listing of arena rooms plus who is online.
  server.define("lobby", HalogenLobby);
  server.define("arena", ArenaRoom).enableRealtimeListing();
  const latency = Number(process.env.HALOGEN_LATENCY ?? 0);
  if (latency > 0) server.simulateLatency(latency);
  return Object.assign(server, { httpServer, clientServed: () => serveClient && statics.hasClient(), clientDir: statics.root });
};
