function haversineMeters(lon1, lat1, lon2, lat2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function polylineLengthMeters(coords) {
  let len = 0;
  for (let i = 1; i < coords.length; i++) {
    len += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  }
  return len;
}

function sqDistToSegment(p, a, b) {
  let x = a[0];
  let y = a[1];
  let dx = b[0] - x;
  let dy = b[1] - y;

  if (dx !== 0 || dy !== 0) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b[0];
      y = b[1];
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }

  dx = p[0] - x;
  dy = p[1] - y;
  return dx * dx + dy * dy;
}

function douglasPeucker(points, tolerance) {
  if (!Array.isArray(points) || points.length <= 2) return points;
  const sqTolerance = tolerance * tolerance;
  const len = points.length;
  const markers = new Uint8Array(len);
  markers[0] = 1;
  markers[len - 1] = 1;

  const stack = [[0, len - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop();
    let maxSqDist = 0;
    let index = 0;

    for (let i = first + 1; i < last; i++) {
      const sqDist = sqDistToSegment(points[i], points[first], points[last]);
      if (sqDist > maxSqDist) {
        index = i;
        maxSqDist = sqDist;
      }
    }

    if (maxSqDist > sqTolerance) {
      markers[index] = 1;
      if (index - first > 1) stack.push([first, index]);
      if (last - index > 1) stack.push([index, last]);
    }
  }

  const result = [];
  for (let i = 0; i < len; i++) {
    if (markers[i]) {
      result.push(points[i]);
    }
  }
  return result;
}

function smoothPolylineChaikin(coords) {
  if (!Array.isArray(coords) || coords.length < 3) return coords;
  const out = [coords[0]];
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const segLen = haversineMeters(p0[0], p0[1], p1[0], p1[1]);
    if (segLen < 6) {
      if (i > 0) out.push(p0);
      continue;
    }
    if (i > 0) {
      out.push([
        Math.round((0.75 * p0[0] + 0.25 * p1[0]) * 1e6) / 1e6,
        Math.round((0.75 * p0[1] + 0.25 * p1[1]) * 1e6) / 1e6
      ]);
    }
    if (i < coords.length - 2) {
      out.push([
        Math.round((0.25 * p0[0] + 0.75 * p1[0]) * 1e6) / 1e6,
        Math.round((0.25 * p0[1] + 0.75 * p1[1]) * 1e6) / 1e6
      ]);
    }
  }
  const last = coords[coords.length - 1];
  const prev = out[out.length - 1];
  if (!prev || prev[0] !== last[0] || prev[1] !== last[1]) {
    out.push(last);
  }
  return out.length >= 2 ? out : coords;
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  push(item) {
    this.items.push(item);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[parent][0] <= this.items[idx][0]) break;
      const tmp = this.items[parent];
      this.items[parent] = this.items[idx];
      this.items[idx] = tmp;
      idx = parent;
    }
  }
  pop() {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      let idx = 0;
      const len = this.items.length;
      while (true) {
        let smallest = idx;
        const left = (idx << 1) + 1;
        const right = left + 1;
        if (left < len && this.items[left][0] < this.items[smallest][0]) smallest = left;
        if (right < len && this.items[right][0] < this.items[smallest][0]) smallest = right;
        if (smallest === idx) break;
        const tmp = this.items[idx];
        this.items[idx] = this.items[smallest];
        this.items[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

function buildTramRailGraph(graphFeatures) {
  const nodes = [];
  const osmNodeMap = new Map();

  const osmNodeCounts = new Map();
  for (const gf of graphFeatures) {
    const nIds = gf.nodes;
    if (Array.isArray(nIds)) {
      for (const nid of nIds) {
        osmNodeCounts.set(nid, (osmNodeCounts.get(nid) || 0) + 1);
      }
    }
  }

  function findOrCreateNode(lon, lat, osmId) {
    if (osmId !== undefined && osmId !== null && osmNodeMap.has(osmId)) {
      return osmNodeMap.get(osmId);
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (Math.abs(n.lon - lon) < 0.00009 && Math.abs(n.lat - lat) < 0.00006) {
        if (haversineMeters(n.lon, n.lat, lon, lat) <= 5) {
          if (osmId !== undefined && osmId !== null && !osmNodeMap.has(osmId)) {
            osmNodeMap.set(osmId, i);
          }
          return i;
        }
      }
    }
    const idx = nodes.length;
    nodes.push({ lon, lat, edges: [] });
    if (osmId !== undefined && osmId !== null) osmNodeMap.set(osmId, idx);
    return idx;
  }

  for (const gf of graphFeatures) {
    const coords = gf.rawCoords;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const preferredDir = gf.preferredDir || 0;
    const nIds = Array.isArray(gf.nodes) && gf.nodes.length === coords.length ? gf.nodes : null;

    let splitStart = 0;
    let accumSinceSplit = 0;
    for (let k = 1; k < coords.length; k++) {
      accumSinceSplit += haversineMeters(coords[k - 1][0], coords[k - 1][1], coords[k][0], coords[k][1]);
      const isLast = k === coords.length - 1;
      const isJunction = nIds ? (osmNodeCounts.get(nIds[k]) || 0) >= 2 : false;

      if (isLast || isJunction || accumSinceSplit >= 35) {
        const subCoords = coords.slice(splitStart, k + 1);
        const u = findOrCreateNode(subCoords[0][0], subCoords[0][1], nIds ? nIds[splitStart] : null);
        const v = findOrCreateNode(
          subCoords[subCoords.length - 1][0],
          subCoords[subCoords.length - 1][1],
          nIds ? nIds[k] : null
        );
        if (u !== v && subCoords.length >= 2) {
          const len = polylineLengthMeters(subCoords);
          const fwdWeight = preferredDir === -1 ? len * 8.0 : len;
          const revWeight = preferredDir === 1 ? len * 8.0 : len;
          nodes[u].edges.push({ to: v, weight: fwdWeight, coords: subCoords });
          nodes[v].edges.push({
            to: u,
            weight: revWeight,
            coords: [...subCoords].reverse()
          });
        }
        splitStart = k;
        accumSinceSplit = 0;
      }
    }
  }

  return { nodes };
}

function routeTramStopSequence(stopCoords, pairCache, tramRailGraph) {
  if (!tramRailGraph || tramRailGraph.nodes.length === 0 || stopCoords.length < 2) {
    return stopCoords;
  }
  const nodes = tramRailGraph.nodes;

  function nearestRailNodes(lon, lat) {
    const near = [];
    const far = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (Math.abs(n.lon - lon) > 0.004 || Math.abs(n.lat - lat) > 0.003) continue;
      const d = haversineMeters(lon, lat, n.lon, n.lat);
      if (d <= 115) near.push({ idx: i, d });
      else if (d <= 240) far.push({ idx: i, d });
    }
    const pool = near.length >= 2 ? near : near.concat(far);
    pool.sort((a, b) => a.d - b.d);
    return pool.slice(0, 5);
  }

  function findRailPath(ptA, ptB, preferredStartIdx = -1) {
    const cacheKey = preferredStartIdx === -1 ? `${ptA[0]},${ptA[1]}->${ptB[0]},${ptB[1]}` : null;
    if (cacheKey && pairCache.has(cacheKey)) return pairCache.get(cacheKey);

    const straight = haversineMeters(ptA[0], ptA[1], ptB[0], ptB[1]);
    const maxDist = Math.max(straight * 3.4, 550);

    const starts = nearestRailNodes(ptA[0], ptA[1]);
    if (preferredStartIdx >= 0 && !starts.some((s) => s.idx === preferredStartIdx)) {
      const pn = nodes[preferredStartIdx];
      if (pn && haversineMeters(ptA[0], ptA[1], pn.lon, pn.lat) <= 130) {
        starts.unshift({ idx: preferredStartIdx, d: 0 });
      }
    }
    const ends = nearestRailNodes(ptB[0], ptB[1]);
    if (starts.length === 0 || ends.length === 0) {
      if (cacheKey) pairCache.set(cacheKey, null);
      return null;
    }

    const endSet = new Map(ends.map((e) => [e.idx, e.d]));
    const dist = new Float64Array(nodes.length).fill(Infinity);
    const prevNode = new Int32Array(nodes.length).fill(-1);
    const prevEdge = new Array(nodes.length).fill(null);
    const heap = new MinHeap();

    for (const s of starts) {
      const initCost = s.idx === preferredStartIdx ? 0 : s.d;
      dist[s.idx] = initCost;
      heap.push([initCost, s.idx]);
    }

    let bestGoal = -1;
    let bestGoalCost = Infinity;

    while (heap.size > 0) {
      const [d, u] = heap.pop();
      if (d > dist[u] || d > maxDist) continue;

      if (endSet.has(u)) {
        const total = d + endSet.get(u);
        if (total < bestGoalCost) {
          bestGoalCost = total;
          bestGoal = u;
        }
        break;
      }

      const edges = nodes[u].edges;
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const nd = d + e.weight;
        if (nd < dist[e.to] && nd <= maxDist) {
          dist[e.to] = nd;
          prevNode[e.to] = u;
          prevEdge[e.to] = e.coords;
          heap.push([nd, e.to]);
        }
      }
    }

    if (bestGoal === -1) {
      if (cacheKey) pairCache.set(cacheKey, null);
      return null;
    }

    const segments = [];
    let cur = bestGoal;
    while (prevNode[cur] !== -1) {
      segments.push(prevEdge[cur]);
      cur = prevNode[cur];
    }
    segments.reverse();

    const pathCoords = [];
    for (const seg of segments) {
      for (const c of seg) {
        const last = pathCoords[pathCoords.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) {
          pathCoords.push(c);
        }
      }
    }
    const res = pathCoords.length >= 2 ? { coords: pathCoords, goalIdx: bestGoal } : null;
    if (cacheKey) pairCache.set(cacheKey, res);
    return res;
  }

  const stitched = [];
  let lastGoalIdx = -1;
  for (let i = 0; i < stopCoords.length - 1; i++) {
    const ptA = stopCoords[i];
    const ptB = stopCoords[i + 1];
    const railSeg = findRailPath(ptA, ptB, lastGoalIdx) || findRailPath(ptA, ptB, -1);
    const segPoints = railSeg ? railSeg.coords : [ptA, ptB];
    lastGoalIdx = railSeg ? railSeg.goalIdx : -1;
    for (const c of segPoints) {
      const last = stitched[stitched.length - 1];
      if (!last || last[0] !== c[0] || last[1] !== c[1]) {
        stitched.push(c);
      }
    }
  }
  return stitched.length >= 2 ? stitched : stopCoords;
}

function normalizeFold(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

module.exports = {
  haversineMeters,
  polylineLengthMeters,
  sqDistToSegment,
  douglasPeucker,
  smoothPolylineChaikin,
  MinHeap,
  buildTramRailGraph,
  routeTramStopSequence,
  normalizeFold
};
