import { SNAP_MAX_DIST_METERS, SNAP_MIN_SPEED_MPS } from './constants.js';
import {
  clamp,
  normalizeDeg,
  shortestAngleDiff,
  lerpAngle,
  projectOntoPolyline,
  positionAtArcLength
} from './geometry.js';

export function syncTramToRoute(v, shapesMap) {
  const shapeEntry = v.shapeId ? shapesMap.get(v.shapeId) : null;
  if (!shapeEntry) {
    v.routeBound = false;
    return;
  }

  const isSameShape = v.activeShapeId === v.shapeId && v.visualArcM !== null;
  const proj = isSameShape
    ? projectOntoPolyline(
        shapeEntry.coords,
        shapeEntry.cumDistM,
        v.rawLon,
        v.rawLat,
        Math.max(0, v.visualArcM - 180),
        v.visualArcM + 1100
      )
    : projectOntoPolyline(shapeEntry.coords, shapeEntry.cumDistM, v.rawLon, v.rawLat);

  if (proj.distM > 140) {
    v.routeBound = false;
    return;
  }

  v.routeBound = true;
  v.lastSnapDist = proj.distM;
  v.measuredArcM = proj.arcDistM;

  if (v.nextStopLon !== null && v.nextStopLat !== null) {
    const refArc = isSameShape ? v.visualArcM : proj.arcDistM;
    const stopProj = projectOntoPolyline(
      shapeEntry.coords,
      shapeEntry.cumDistM,
      v.nextStopLon,
      v.nextStopLat,
      Math.max(0, refArc - 50),
      refArc + 1800
    );
    v.nextStopArcM = stopProj.distM <= 120 ? stopProj.arcDistM : null;
  } else {
    v.nextStopArcM = null;
  }

  if (!isSameShape || Math.abs(v.measuredArcM - v.visualArcM) > 1500) {
    v.activeShapeId = v.shapeId;
    v.visualArcM = v.measuredArcM;
    v.currentSpeedMps = v.rawSpeed > 0.5 ? v.rawSpeed : 4.5;
    v.dwellUntilMs = 0;
    const pos = positionAtArcLength(shapeEntry.coords, shapeEntry.cumDistM, v.visualArcM, 1);
    v.renderLon = pos.lon;
    v.renderLat = pos.lat;
    v.renderBearing = pos.bearing;
  }
}

export function updateTramKinematics(v, dtFrameSec, nowMs, shapesMap, railSegmentsList) {
  const shapeEntry = v.shapeId ? shapesMap.get(v.shapeId) : null;
  if (shapeEntry && !v.routeBound) {
    syncTramToRoute(v, shapesMap);
  }

  if (shapeEntry && v.routeBound && v.visualArcM !== null) {
    const deltaArcM = v.measuredArcM - v.visualArcM;
    const isStoppedStatus = v.currentStatus === 1 || v.currentStatus === 'STOPPED_AT';
    const baseCruise = v.rawSpeed > 0.8 ? v.rawSpeed : isStoppedStatus ? 0 : 5.6;

    let desiredSpeed = baseCruise;
    if (deltaArcM > 12) {
      desiredSpeed = Math.min(15.5, Math.max(baseCruise, 4.5) + deltaArcM / 15);
    } else if (deltaArcM < -12) {
      desiredSpeed = Math.max(0, baseCruise + deltaArcM / 12);
    }

    const distToStop = v.nextStopArcM !== null ? v.nextStopArcM - v.visualArcM : Infinity;
    if (v.dwellUntilMs && nowMs < v.dwellUntilMs) {
      desiredSpeed = 0;
    } else if (distToStop >= 0 && distToStop <= 2.8) {
      if (v.lastDwelledStopId !== v.currentStopId && (isStoppedStatus || v.rawSpeed <= 2.0 || deltaArcM < 25)) {
        v.visualArcM = v.nextStopArcM;
        v.currentSpeedMps = 0;
        v.dwellUntilMs = nowMs + 9500;
        v.lastDwelledStopId = v.currentStopId;
        desiredSpeed = 0;
      }
    } else if (distToStop > 2.8 && distToStop < 45) {
      const approachCap = Math.max(0.8, (distToStop / 45) * Math.max(desiredSpeed, 5.0));
      desiredSpeed = Math.min(desiredSpeed, approachCap);
    }

    const maxDv = 2.4 * dtFrameSec;
    v.currentSpeedMps = Math.max(0, v.currentSpeedMps + clamp(desiredSpeed - v.currentSpeedMps, -maxDv, maxDv));

    v.visualArcM = clamp(v.visualArcM + v.currentSpeedMps * dtFrameSec, 0, shapeEntry.totalLen);
    const pos = positionAtArcLength(shapeEntry.coords, shapeEntry.cumDistM, v.visualArcM, 1);

    v.renderLon = pos.lon;
    v.renderLat = pos.lat;
    v.renderBearing = lerpAngle(v.renderBearing, pos.bearing, 0.25);
    v.isSnapped = true;
    return;
  }

  let bestSeg = null;
  let bestProj = null;
  let bestDist = Infinity;
  const pad = 0.004;
  for (let i = 0; i < railSegmentsList.length; i++) {
    const seg = railSegmentsList[i];
    const [minLon, minLat, maxLon, maxLat] = seg.bbox;
    if (v.rawLon < minLon - pad || v.rawLon > maxLon + pad || v.rawLat < minLat - pad || v.rawLat > maxLat + pad) {
      continue;
    }
    const p = projectOntoPolyline(seg.coords, seg.cumDistM, v.rawLon, v.rawLat);
    if (p.distM < bestDist) {
      bestDist = p.distM;
      bestSeg = seg;
      bestProj = p;
    }
  }

  if (bestSeg && bestProj) {
    let dirSign = 1;
    if (v.hasBearing && Math.abs(shortestAngleDiff(bestProj.bearing, v.rawBearing)) > 95) {
      dirSign = -1;
    }
    const dt = clamp((nowMs - v.motionOriginTime) / 1000, 0, 20);
    const adv = v.rawSpeed > SNAP_MIN_SPEED_MPS ? v.rawSpeed * dt : 0;
    const pos = positionAtArcLength(bestSeg.coords, bestSeg.cumDistM, bestProj.arcDistM + dirSign * adv, dirSign);
    v.renderLon = pos.lon;
    v.renderLat = pos.lat;
    v.renderBearing = lerpAngle(v.renderBearing, pos.bearing, 0.25);
    v.isSnapped = true;
    v.lastSnapDist = bestProj.distM;
  } else {
    v.renderLon = v.rawLon;
    v.renderLat = v.rawLat;
    v.isSnapped = false;
  }
}

/**
 * Zero-allocation polyline projection snapping for trolleybuses, buses, and trains
 * (replaces @turf/turf nearestPointOnLine in the 60 FPS loop).
 */
export function snapRoadVehicleToShape(shapeEntry, lon, lat, fallbackBearing, vehicleState) {
  const [minLon, minLat, maxLon, maxLat] = shapeEntry.bbox;
  const pad = 0.0012;
  if (lon < minLon - pad || lon > maxLon + pad || lat < minLat - pad || lat > maxLat + pad) {
    return { snapped: false, lon, lat, bearing: fallbackBearing, dist: null };
  }

  const proj = projectOntoPolyline(shapeEntry.coords, shapeEntry.cumDistM, lon, lat);
  if (!Number.isFinite(proj.distM) || proj.distM >= SNAP_MAX_DIST_METERS) {
    return { snapped: false, lon, lat, bearing: fallbackBearing, dist: Number.isFinite(proj.distM) ? proj.distM : null };
  }

  let curveBearing = proj.bearing;
  if (vehicleState.hasBearing && Math.abs(shortestAngleDiff(curveBearing, fallbackBearing)) > 95) {
    curveBearing = normalizeDeg(curveBearing + 180);
  }

  return { snapped: true, lon: proj.lon, lat: proj.lat, bearing: curveBearing, dist: proj.distM };
}
