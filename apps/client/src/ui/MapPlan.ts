import { TEAM_COLORS, type MapDef } from "@halogen/shared";

const cache = new Map<string, string>();

/**
 * Top-down tactical plan of a map (cover, buildings, spawns), drawn once from
 * its collision boxes into a small image for the lobby map cards.
 */
export const mapPlan = (map: MapDef, w = 400, h = 200): string => {
  const key = `${map.id}:${w}x${h}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  // Bounds from the walkable spawns and solid geometry.
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  // Fit the playable footprint: spawns plus every solid that isn't a ground slab or perimeter.
  for (const s of map.spawns) {
    minX = Math.min(minX, s.pos.x);
    maxX = Math.max(maxX, s.pos.x);
    minZ = Math.min(minZ, s.pos.z);
    maxZ = Math.max(maxZ, s.pos.z);
  }
  for (const b of map.boxes) {
    if (b.hidden) continue;
    if (b.collide === false || b.size[0] > 40 || b.size[2] > 40 || b.size[1] < 0.4) continue;
    if (Math.abs(b.pos[0]) > map.halfSize - 1 || Math.abs(b.pos[2]) > map.halfSize - 1) continue;
    minX = Math.min(minX, b.pos[0] - b.size[0] / 2);
    maxX = Math.max(maxX, b.pos[0] + b.size[0] / 2);
    minZ = Math.min(minZ, b.pos[2] - b.size[2] / 2);
    maxZ = Math.max(maxZ, b.pos[2] + b.size[2] / 2);
  }
  const pad = 2;
  minX -= pad;
  maxX += pad;
  minZ -= pad;
  maxZ += pad;
  const scale = Math.min((w - 16) / (maxX - minX), (h - 16) / (maxZ - minZ));
  const ox = w / 2 - ((minX + maxX) / 2) * scale;
  const oz = h / 2 - ((minZ + maxZ) / 2) * scale;

  g.fillStyle = "#0d1116";
  g.fillRect(0, 0, w, h);
  // Faint 10 m grid.
  g.strokeStyle = "rgba(255,255,255,0.04)";
  g.lineWidth = 1;
  for (let x = Math.ceil(minX / 10) * 10; x <= maxX; x += 10) {
    g.beginPath();
    g.moveTo(ox + x * scale, 0);
    g.lineTo(ox + x * scale, h);
    g.stroke();
  }
  for (let z = Math.ceil(minZ / 10) * 10; z <= maxZ; z += 10) {
    g.beginPath();
    g.moveTo(0, oz + z * scale);
    g.lineTo(w, oz + z * scale);
    g.stroke();
  }
  // Solid boxes, lighter the taller they are; low cover in warm grey.
  const solids = map.boxes.filter((b) => b.collide !== false && b.size[1] > 0.4 && b.pos[1] + b.size[1] / 2 > 0.5);
  solids.sort((a, b) => a.pos[1] + a.size[1] / 2 - (b.pos[1] + b.size[1] / 2));
  for (const b of solids) {
    const top = b.pos[1] + b.size[1] / 2;
    if (b.size[0] > 60 || b.size[2] > 60) continue; // ground slabs
    const yaw = b.rot ? 2 * Math.atan2(b.rot[1], b.rot[3]) : 0;
    const t = Math.min(1, top / 8);
    g.fillStyle = top < 1.6 ? "rgba(255,170,110,0.55)" : `rgba(${Math.round(70 + 90 * t)},${Math.round(80 + 90 * t)},${Math.round(92 + 90 * t)},0.95)`;
    g.save();
    g.translate(ox + b.pos[0] * scale, oz + b.pos[2] * scale);
    g.rotate(-yaw);
    g.fillRect((-b.size[0] / 2) * scale, (-b.size[2] / 2) * scale, b.size[0] * scale, b.size[2] * scale);
    g.restore();
  }
  for (const cy of map.cylinders ?? []) {
    if (cy.hidden) continue;
    if (cy.collide === false) continue;
    g.fillStyle = "rgba(255,170,110,0.5)";
    g.beginPath();
    g.arc(ox + ((cy.from[0] + cy.to[0]) / 2) * scale, oz + ((cy.from[2] + cy.to[2]) / 2) * scale, Math.max(1.2, cy.radius * scale), 0, Math.PI * 2);
    g.fill();
  }
  // Spawns: red holds the west half, blue the east.
  for (const s of map.spawns) {
    const col = TEAM_COLORS[s.pos.x < 0 ? 0 : 1];
    g.fillStyle = `#${col.toString(16).padStart(6, "0")}`;
    g.beginPath();
    g.arc(ox + s.pos.x * scale, oz + s.pos.z * scale, 3, 0, Math.PI * 2);
    g.fill();
  }
  const url = c.toDataURL("image/png");
  cache.set(key, url);
  return url;
};
