/**
 * pathfinding.js — Obstacle-Aware Graph-Based Indoor Pathfinding Engine (Dijkstra / A*)
 */

export const NAV_NODES = {
  entrance:    { id: "entrance",    label: "Main Entrance",        x: 70,  y: 300, zone: "Entry Vestibule" },
  reception:   { id: "reception",   label: "Reception Lobby",      x: 190, y: 300, zone: "Central Lobby" },
  corridorS:   { id: "corridorS",   label: "South Corridor",       x: 330, y: 300, zone: "Main Spine" },
  corridorC:   { id: "corridorC",   label: "Central Junction",     x: 330, y: 195, zone: "Central Spine" },
  corridorN:   { id: "corridorN",   label: "North Corridor",       x: 330, y: 85,  zone: "North Wing" },
  workstation: { id: "workstation", label: "Workstation Rig",      x: 140, y: 120, zone: "Studio Bay" },
  archive:     { id: "archive",     label: "Library Archive",      x: 70,  y: 85,  zone: "West Wall" },
  lounge:      { id: "lounge",      label: "Lounge Suite",         x: 495, y: 115, zone: "East Lounge" },
  windowWall:  { id: "windowWall",  label: "Daylight Aperture",    x: 545, y: 195, zone: "East Curtain" },
  gallery:     { id: "gallery",     label: "Architectural Wall",   x: 495, y: 295, zone: "Gallery Bay" }
};

export const NAV_POIS = [
  "entrance",
  "reception",
  "workstation",
  "archive",
  "lounge",
  "windowWall",
  "gallery"
];

// Walkable edges (bidirectional); edges marked obstacleGroup: 'centerBlock' can be toggled
export const NAV_EDGES = [
  { a: "entrance",    b: "reception" },
  { a: "reception",   b: "corridorS" },
  { a: "reception",   b: "workstation" },
  { a: "workstation", b: "archive" },
  { a: "archive",     b: "corridorN" },
  { a: "workstation", b: "corridorN" },
  { a: "workstation", b: "corridorC", obstacleGroup: "centerBlock" },
  { a: "corridorS",   b: "corridorC" },
  { a: "corridorC",   b: "corridorN", obstacleGroup: "centerBlock" },
  { a: "corridorN",   b: "lounge" },
  { a: "corridorC",   b: "lounge",    obstacleGroup: "centerBlock" },
  { a: "lounge",      b: "windowWall" },
  { a: "windowWall",  b: "gallery" },
  { a: "corridorS",   b: "gallery" },
  { a: "corridorC",   b: "gallery" }
];

// Visual obstacles on floorplan (coords in SVG 600x360 space; ~40px = 1m)
export const FLOOR_OBSTACLES = [
  { id: "obs-desk",    x: 110, y: 145, w: 92,  h: 48, label: "Studio Desk" },
  { id: "obs-shelf",   x: 34,  y: 120, w: 34,  h: 115, label: "Archive Unit" },
  { id: "obs-sofa",    x: 430, y: 145, w: 68,  h: 82, label: "Lounge Island" },
  { id: "obs-partition", x: 235, y: 165, w: 58, h: 66, label: "Center Partition" }
];

const PX_PER_METER = 48;

function edgeDist(u, v) {
  const a = NAV_NODES[u];
  const b = NAV_NODES[v];
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Computes shortest path between startId and endId via A* / Dijkstra
 */
export function findShortestPath(startId, endId, blockCenterCorridor = false) {
  if (!NAV_NODES[startId] || !NAV_NODES[endId]) return null;
  if (startId === endId) {
    return {
      path: [startId],
      distanceMeters: 0,
      walkSeconds: 0,
      steps: [`You are already at ${NAV_NODES[startId].label}.`]
    };
  }

  const adj = {};
  Object.keys(NAV_NODES).forEach((k) => { adj[k] = []; });

  NAV_EDGES.forEach((edge) => {
    if (blockCenterCorridor && edge.obstacleGroup === "centerBlock") return;
    const w = edgeDist(edge.a, edge.b);
    adj[edge.a].push({ to: edge.b, weight: w });
    adj[edge.b].push({ to: edge.a, weight: w });
  });

  const dist = {};
  const prev = {};
  const visited = new Set();
  Object.keys(NAV_NODES).forEach((k) => { dist[k] = Infinity; prev[k] = null; });
  dist[startId] = 0;

  while (true) {
    let u = null;
    let best = Infinity;
    for (const k of Object.keys(NAV_NODES)) {
      if (!visited.has(k) && dist[k] < best) {
        best = dist[k];
        u = k;
      }
    }
    if (!u || u === endId) break;
    visited.add(u);

    for (const { to, weight } of adj[u]) {
      if (visited.has(to)) continue;
      const alt = dist[u] + weight;
      if (alt < dist[to]) {
        dist[to] = alt;
        prev[to] = u;
      }
    }
  }

  if (dist[endId] === Infinity) return null;

  const path = [];
  let curr = endId;
  while (curr) {
    path.unshift(curr);
    curr = prev[curr];
  }

  const distanceMeters = +(dist[endId] / PX_PER_METER).toFixed(1);
  const walkSeconds = Math.max(2, Math.round(distanceMeters / 1.25));
  const steps = buildTurnByTurn(path, blockCenterCorridor);

  return { path, distanceMeters, walkSeconds, steps };
}

function buildTurnByTurn(path, obstacleActive) {
  const instructions = [];
  if (path.length < 2) return instructions;

  instructions.push(
    `Start at ${NAV_NODES[path[0]].label} (${NAV_NODES[path[0]].zone}).`
  );

  for (let i = 1; i < path.length; i++) {
    const prev = NAV_NODES[path[i - 1]];
    const curr = NAV_NODES[path[i]];
    const segM = (Math.hypot(curr.x - prev.x, curr.y - prev.y) / PX_PER_METER).toFixed(1);

    if (i === path.length - 1) {
      instructions.push(`Proceed ${segM}m into ${curr.zone} and arrive at ${curr.label}.`);
    } else {
      const next = NAV_NODES[path[i + 1]];
      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const cross = v1x * v2y - v1y * v2x;
      const dot = v1x * v2x + v1y * v2y;
      const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1;
      const cos = dot / mag;

      let turn = "Continue straight";
      if (cos < 0.85) {
        turn = cross > 0 ? "Turn right" : "Turn left";
      }
      const detourNote = obstacleActive && curr.id === "corridorN" ? " (detouring around central obstacle)" : "";
      instructions.push(`Walk ${segM}m to ${curr.label}, then ${turn.toLowerCase()}${detourNote}.`);
    }
  }
  return instructions;
}
