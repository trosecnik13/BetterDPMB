import { DEG_TO_RAD, EARTH_METERS_PER_DEG_LAT } from './constants.js';

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function normalizeDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

export function shortestAngleDiff(fromDeg, toDeg) {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

export function lerpAngle(fromDeg, toDeg, t) {
  return normalizeDeg(fromDeg + shortestAngleDiff(fromDeg, toDeg) * t);
}

export function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

export function haversineMeters(lon1, lat1, lon2, lat2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function geoBearing(lon1, lat1, lon2, lat2) {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lon2 - lon1) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return normalizeDeg((Math.atan2(y, x) * 180) / Math.PI);
}

export function computeBBox(coords) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const [lon, lat] = coords[i];
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

export function computeCumulativeDistances(coords) {
  const cum = new Float64Array(coords.length);
  for (let i = 1; i < coords.length; i++) {
    const [lon1, lat1] = coords[i - 1];
    const [lon2, lat2] = coords[i];
    const cosLat = Math.cos(((lat1 + lat2) * 0.5) * DEG_TO_RAD);
    const dx = (lon2 - lon1) * EARTH_METERS_PER_DEG_LAT * cosLat;
    const dy = (lat2 - lat1) * EARTH_METERS_PER_DEG_LAT;
    cum[i] = cum[i - 1] + Math.hypot(dx, dy);
  }
  return cum;
}

export function segmentBearing(a, b) {
  const cosLat = Math.cos(((a[1] + b[1]) * 0.5) * DEG_TO_RAD);
  const dx = (b[0] - a[0]) * cosLat;
  const dy = b[1] - a[1];
  return normalizeDeg((Math.atan2(dx, dy) * 180) / Math.PI);
}

/**
 * Project [lon, lat] onto polyline, optionally restricting arc-length window [minArcM, maxArcM].
 */
export function projectOntoPolyline(coords, cumDistM, lon, lat, minArcM = -Infinity, maxArcM = Infinity) {
  const cosLat = Math.cos(lat * DEG_TO_RAD);
  const mPerLon = EARTH_METERS_PER_DEG_LAT * cosLat;
  const mPerLat = EARTH_METERS_PER_DEG_LAT;

  let bestDistSq = Infinity;
  let bestSegIdx = -1;
  let bestT = 0;
  let bestLon = coords[0][0];
  let bestLat = coords[0][1];

  for (let i = 0; i < coords.length - 1; i++) {
    if (cumDistM[i + 1] < minArcM || cumDistM[i] > maxArcM) continue;

    const ax = coords[i][0];
    const ay = coords[i][1];
    const bx = coords[i + 1][0];
    const by = coords[i + 1][1];

    const dx = (bx - ax) * mPerLon;
    const dy = (by - ay) * mPerLat;
    const px = (lon - ax) * mPerLon;
    const py = (lat - ay) * mPerLat;
    const lenSq = dx * dx + dy * dy;

    let t = lenSq > 0 ? (px * dx + py * dy) / lenSq : 0;
    t = clamp(t, 0, 1);

    const ex = px - t * dx;
    const ey = py - t * dy;
    const dSq = ex * ex + ey * ey;

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestSegIdx = i;
      bestT = t;
      bestLon = ax + t * (bx - ax);
      bestLat = ay + t * (by - ay);
    }
  }

  if (bestSegIdx === -1) {
    return minArcM > -Infinity || maxArcM < Infinity
      ? projectOntoPolyline(coords, cumDistM, lon, lat)
      : { distM: Infinity, segIdx: 0, t: 0, arcDistM: 0, lon, lat, bearing: 0 };
  }

  const segLen = cumDistM[bestSegIdx + 1] - cumDistM[bestSegIdx];
  const arcDistM = cumDistM[bestSegIdx] + bestT * segLen;
  const bearing = segmentBearing(coords[bestSegIdx], coords[bestSegIdx + 1]);

  return {
    distM: Math.sqrt(bestDistSq),
    segIdx: bestSegIdx,
    t: bestT,
    arcDistM,
    lon: bestLon,
    lat: bestLat,
    bearing
  };
}

export function positionAtArcLength(coords, cumDistM, targetArcM, directionSign = 1) {
  const totalLen = cumDistM[cumDistM.length - 1];
  const clamped = clamp(targetArcM, 0, totalLen);

  let lo = 0;
  let hi = cumDistM.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumDistM[mid] <= clamped) lo = mid;
    else hi = mid - 1;
  }

  const segStart = cumDistM[lo];
  const segEnd = cumDistM[lo + 1];
  const segLen = segEnd - segStart;
  const t = segLen > 0 ? (clamped - segStart) / segLen : 0;

  const a = coords[lo];
  const b = coords[lo + 1];
  const lon = a[0] + t * (b[0] - a[0]);
  const lat = a[1] + t * (b[1] - a[1]);

  let bearing = segmentBearing(a, b);
  if (directionSign < 0) bearing = normalizeDeg(bearing + 180);

  return { lon, lat, bearing };
}
