const GtfsRealtimeBindings = require('gtfs-realtime-bindings');
const { WebSocket } = require('ws');
const { GTFS_RT_URL, GTFS_RT_FALLBACK_URL } = require('./config');
const { haversineMeters } = require('./geo');
const { recordStopDepartureDelay } = require('./db');
const { classifyVehicleType, resolveLineName, resolveVehicleModel } = require('./fleet');
const {
  gtfsState,
  normalizeRtStopId,
  extractBaseStopId,
  getPragueTimeInfo,
  getActiveServiceIdsForDate
} = require('./gtfs');

const prevVehicleStopMap = new Map();
const sseClients = new Set();

let wssRef = null;
let lastETag = null;
let lastModified = null;
let lastPollAt = null;
let lastSuccessPollAt = null;
let lastPollStatus = null;
let rtError = null;
let isPolling = false;

let latestSnapshot = {
  type: 'vehicles',
  timestamp: Date.now(),
  feedTimestamp: null,
  count: 0,
  vehicles: []
};
let latestSnapshotJson = JSON.stringify(latestSnapshot);

function setWebSocketServer(wss) {
  wssRef = wss;
}

function clearPrevVehicleStops() {
  prevVehicleStopMap.clear();
}

function computeVehicleDelayAndStop(
  vp,
  tripId,
  timestamp,
  vehicleId,
  label,
  lineName,
  vehicleType,
  deps = null
) {
  const stopsInfoMap = deps?.stopsInfoMap || gtfsState.stopsInfoMap;
  const tripTimetablesMap = deps?.tripTimetablesMap || gtfsState.tripTimetablesMap;
  const recordDelayFn = deps?.recordDelayFn || recordStopDepartureDelay;
  const vehicleStopMap = deps?.prevVehicleStopMap || prevVehicleStopMap;

  const normStopId = normalizeRtStopId(vp.stopId || '');
  const stopInfo = normStopId ? stopsInfoMap.get(normStopId) : null;
  const timetable = tripId ? tripTimetablesMap.get(tripId) : null;

  let currentStopName = stopInfo?.name || '';
  let currentStopBaseId = stopInfo?.baseId || extractBaseStopId(normStopId);
  let delaySec = null;
  let nextStopLon = stopInfo?.lon ?? null;
  let nextStopLat = stopInfo?.lat ?? null;
  let prevStopLon = null;
  let prevStopLat = null;
  let scheduledSegmentSec = null;
  let currentStopIdx = null;
  let totalStops = timetable ? timetable.length : 0;
  let originStopName = '';
  let tripProgressPct = null;
  const stopZone = stopInfo?.zone || '';

  if (timetable && timetable.length > 0) {
    const firstStopObj = stopsInfoMap.get(timetable[0][0]);
    if (firstStopObj) originStopName = firstStopObj.name;
    const targetBaseId = currentStopBaseId;
    let stopIdx = -1;

    if (normStopId) {
      stopIdx = timetable.findIndex((entry) => entry[0] === normStopId);
      if (stopIdx === -1 && targetBaseId) {
        stopIdx = timetable.findIndex((entry) => extractBaseStopId(entry[0]) === targetBaseId);
      }
    }

    if (stopIdx !== -1) {
      currentStopIdx = stopIdx;
      const currEntry = timetable[stopIdx];
      const currStopObj = stopsInfoMap.get(currEntry[0]);
      if (!currentStopName && currStopObj) currentStopName = currStopObj.name;
      if (!currentStopBaseId) currentStopBaseId = extractBaseStopId(currEntry[0]);
      if (currStopObj) {
        nextStopLon = currStopObj.lon;
        nextStopLat = currStopObj.lat;
      }

      const { dateKey, secOfDay } = getPragueTimeInfo(timestamp);
      const firstDep = timetable[0][1] ?? 0;
      const adjustedActual = secOfDay < firstDep - 7200 && firstDep >= 20 * 3600 ? secOfDay + 86400 : secOfDay;

      let expectedSec = currEntry[2] ?? currEntry[1];
      let frac = 1;

      if (stopIdx > 0) {
        const prevEntry = timetable[stopIdx - 1];
        const prevStopObj = stopsInfoMap.get(prevEntry[0]);
        if (prevStopObj) {
          prevStopLon = prevStopObj.lon;
          prevStopLat = prevStopObj.lat;
        }
        const prevDep = prevEntry[1] ?? prevEntry[2];
        const currArr = currEntry[2] ?? currEntry[1];
        if (prevDep !== null && currArr !== null && currArr > prevDep) {
          scheduledSegmentSec = currArr - prevDep;
        }
        if (vp.currentStatus !== 1 && vp.currentStatus !== 'STOPPED_AT' && prevStopObj && currStopObj && vp.position) {
          const dPrev = haversineMeters(prevStopObj.lon, prevStopObj.lat, vp.position.longitude, vp.position.latitude);
          const dNext = haversineMeters(vp.position.longitude, vp.position.latitude, currStopObj.lon, currStopObj.lat);
          const total = dPrev + dNext;
          if (total > 20) {
            frac = Math.min(1, Math.max(0, dPrev / total));
            if (prevDep !== null && currArr !== null) {
              const rawSeg = currArr - prevDep;
              const effectiveSeg =
                stopIdx === timetable.length - 1 && rawSeg > 240
                  ? Math.min(rawSeg, Math.max(60, Math.round(total / 7.5)))
                  : rawSeg;
              expectedSec = prevDep + frac * effectiveSeg;
            }
          }
        }
      } else {
        frac = 0;
      }

      if (timetable.length > 1) {
        const rawPct = Math.round(((Math.max(0, stopIdx - (1 - frac))) / (timetable.length - 1)) * 100);
        tripProgressPct = Math.min(100, Math.max(0, rawPct));
      }

      if (expectedSec !== null && Number.isFinite(expectedSec)) {
        const rawDelay = Math.round(adjustedActual - expectedSec);
        if (rawDelay >= -900 && rawDelay <= 7200) {
          delaySec = rawDelay;
        }
      }

      const prevState = vehicleStopMap.get(vehicleId);
      const isStoppedAt = vp.currentStatus === 1 || vp.currentStatus === 'STOPPED_AT';
      if (!isStoppedAt) {
        let departedEntry = null;
        let minDepartureDistM = 25;
        if (
          prevState &&
          prevState.tripId === tripId &&
          stopIdx > prevState.stopIdx &&
          prevState.stopIdx >= 0 &&
          prevState.stopIdx < timetable.length
        ) {
          departedEntry = timetable[prevState.stopIdx];
          minDepartureDistM = 15;
        } else if (stopIdx > 0 && frac <= 0.40) {
          departedEntry = timetable[stopIdx - 1];
          minDepartureDistM = 25;
        }

        if (departedEntry) {
          const departedStop = stopsInfoMap.get(departedEntry[0]);
          const departedDepSec = departedEntry[1] ?? departedEntry[2];
          if (departedStop && departedDepSec !== null && Number.isFinite(departedDepSec)) {
            const dDeparted = vp.position
              ? haversineMeters(departedStop.lon, departedStop.lat, vp.position.longitude, vp.position.latitude)
              : null;
            if (dDeparted === null || dDeparted >= minDepartureDistM) {
              const estTravelSec = dDeparted !== null ? Math.min(120, Math.round(dDeparted / 9.0)) : 0;
              const rawDepDelay = Math.round(adjustedActual - estTravelSec - departedDepSec);
              if (rawDepDelay >= -90 && rawDepDelay <= 7200) {
                const cleanDepDelay = Math.max(0, rawDepDelay);
                recordDelayFn(
                  departedStop.baseId,
                  departedStop.name,
                  lineName,
                  vehicleType,
                  tripId,
                  label,
                  cleanDepDelay,
                  dateKey
                );
              }
            }
          }
        }
      }

      vehicleStopMap.set(vehicleId, { tripId, stopIdx });
    }
  }

  return {
    normStopId,
    currentStopBaseId,
    currentStopName,
    delaySec,
    nextStopLon,
    nextStopLat,
    prevStopLon,
    prevStopLat,
    scheduledSegmentSec,
    currentStopIdx,
    totalStops,
    originStopName,
    tripProgressPct,
    stopZone
  };
}

function broadcastSnapshot() {
  if (wssRef) {
    for (const client of wssRef.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(latestSnapshotJson);
        } catch {
          try {
            client.terminate();
          } catch {}
        }
      }
    }
  }
  if (sseClients.size > 0) {
    const ssePayload = `data: ${latestSnapshotJson}\n\n`;
    for (const res of sseClients) {
      try {
        if (!res.writableEnded) {
          res.write(ssePayload);
        } else {
          sseClients.delete(res);
        }
      } catch {
        sseClients.delete(res);
      }
    }
  }
}

async function pollRealtimeFeed() {
  if (isPolling) return;
  isPolling = true;
  lastPollAt = Date.now();

  try {
    const staleMs = lastSuccessPollAt ? Date.now() - lastSuccessPollAt : Infinity;
    const forceFresh = staleMs > 6000;
    const headers = {
      'User-Agent': 'BetterDPMB/1.0',
      'Cache-Control': 'no-cache, no-store',
      Pragma: 'no-cache'
    };
    if (!forceFresh) {
      if (lastETag) headers['If-None-Match'] = lastETag;
      if (lastModified) headers['If-Modified-Since'] = lastModified;
    }

    let res;
    let usedFallback = false;
    const reqUrl = forceFresh ? `${GTFS_RT_URL}?t=${Math.floor(Date.now() / 1500)}` : GTFS_RT_URL;
    try {
      // Independent timeout per request so fallback is never aborted by primary timeout
      res = await fetch(reqUrl, { headers, signal: AbortSignal.timeout(7000) });
      if (res.status !== 304 && !res.ok) {
        throw new Error(`Primary HTTP ${res.status}`);
      }
    } catch {
      usedFallback = true;
      res = await fetch(GTFS_RT_FALLBACK_URL, {
        headers: { 'User-Agent': 'BetterDPMB/1.0', 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(7000)
      });
    }

    lastPollStatus = res.status;

    if (res.status === 304) {
      rtError = null;
      return;
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    if (!usedFallback) {
      const etag = res.headers.get('etag');
      const mod = res.headers.get('last-modified');
      if (etag && etag === lastETag && latestSnapshot.count > 0) {
        rtError = null;
        return;
      }
      if (etag) lastETag = etag;
      if (mod) lastModified = mod;
    }

    const buffer = await res.arrayBuffer();
    const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(buffer));
    const feedTimestamp = feed.header?.timestamp ? Number(feed.header.timestamp) : Math.floor(Date.now() / 1000);
    if (latestSnapshot.feedTimestamp && feedTimestamp === latestSnapshot.feedTimestamp && latestSnapshot.count > 0) {
      rtError = null;
      return;
    }

    const activeLabels = new Set();
    for (const entity of feed.entity) {
      const lbl = entity.vehicle?.vehicle?.label || entity.vehicle?.vehicle?.id;
      if (lbl) activeLabels.add(String(lbl));
    }

    const tripUpdatesByTrip = new Map();
    const tripUpdatesByVehicle = new Map();
    for (const entity of feed.entity) {
      if (!entity.tripUpdate) continue;
      const tu = entity.tripUpdate;
      const tripId = tu.trip?.tripId || '';
      const routeId = tu.trip?.routeId || '';
      const vehicleId = tu.vehicle?.id || '';
      let delay = null;
      if (tu.delay !== undefined && tu.delay !== null) delay = Number(tu.delay);
      else if (Array.isArray(tu.stopTimeUpdate) && tu.stopTimeUpdate.length > 0) {
        const firstStu = tu.stopTimeUpdate[0];
        if (firstStu.departure?.delay !== undefined) delay = Number(firstStu.departure.delay);
        else if (firstStu.arrival?.delay !== undefined) delay = Number(firstStu.arrival.delay);
      }
      const info = { tripId, routeId, delay };
      if (tripId) tripUpdatesByTrip.set(tripId, info);
      if (vehicleId) tripUpdatesByVehicle.set(vehicleId, info);
    }

    const activeServiceIds = getActiveServiceIdsForDate(new Date());
    const candidatesByUid = new Map();
    const nowSec = Math.floor(Date.now() / 1000);

    for (const entity of feed.entity) {
      if (!entity.vehicle || !entity.vehicle.position) continue;
      const vp = entity.vehicle;
      const pos = vp.position;
      if (!Number.isFinite(pos.latitude) || !Number.isFinite(pos.longitude)) continue;

      const vehicleId = String(vp.vehicle?.id || entity.id || '').trim();
      const rawLabel = vp.vehicle?.label ? String(vp.vehicle.label).trim() : '';
      const label = rawLabel || vehicleId || String(entity.id || '');
      const tuInfo =
        (vp.trip?.tripId && tripUpdatesByTrip.get(vp.trip.tripId)) ||
        (vehicleId && tripUpdatesByVehicle.get(vehicleId)) ||
        null;

      const tripId = vp.trip?.tripId || tuInfo?.tripId || '';
      const trip = tripId ? gtfsState.tripsMap.get(tripId) : null;

      const routeId = vp.trip?.routeId || trip?.routeId || tuInfo?.routeId || '';
      const route = routeId ? gtfsState.routesMap.get(routeId) : null;
      const routeFallback = routeId ? gtfsState.routeFallbackMap.get(routeId) : null;

      const lineName = resolveLineName(route, routeId);
      const headsign = trip?.headsign || routeFallback?.headsign || '';
      const shapeId = trip?.shapeId || routeFallback?.shapeId || '';
      const routeType = route ? route.type : null;
      const vehicleType = classifyVehicleType(routeType, lineName);

      const timestamp = vp.timestamp ? Number(vp.timestamp) : feedTimestamp || nowSec;
      const uid = rawLabel ? `${vehicleType}_${rawLabel}` : vehicleId || `${vehicleType}-${lineName}-${candidatesByUid.size}`;

      const isServiceToday = Boolean(
        trip && (activeServiceIds.size === 0 || !trip.serviceId || activeServiceIds.has(trip.serviceId))
      );
      const hasTt = Boolean(tripId && gtfsState.tripTimetablesMap.has(tripId));
      const hasStop = Boolean(vp.stopId);
      const score =
        (isServiceToday ? 1000 : 0) +
        (hasTt ? 100 : 0) +
        (hasStop ? 40 : 0) +
        (trip?.exceptional ? 10 : 0) +
        (vehicleId === `${rawLabel}0` ? 5 : 0);

      const prevCand = candidatesByUid.get(uid);
      if (prevCand) {
        if (score < prevCand.score) continue;
        if (score === prevCand.score && timestamp <= prevCand.timestamp) continue;
      }

      candidatesByUid.set(uid, {
        uid,
        vp,
        pos,
        label,
        tuInfo,
        tripId,
        trip,
        routeId,
        route,
        lineName,
        headsign,
        shapeId,
        vehicleType,
        timestamp,
        isServiceToday,
        score
      });
    }

    const vehicles = [];
    const activeUids = new Set();

    for (const c of candidatesByUid.values()) {
      const {
        uid,
        vp,
        pos,
        label,
        tuInfo,
        tripId,
        trip,
        routeId,
        route,
        lineName,
        headsign,
        shapeId,
        vehicleType,
        timestamp,
        isServiceToday
      } = c;
      activeUids.add(uid);

      const speed = pos.speed !== undefined && pos.speed !== null && Number.isFinite(pos.speed) ? Number(pos.speed) : null;
      const bearing =
        pos.bearing !== undefined && pos.bearing !== null && Number.isFinite(pos.bearing) ? Number(pos.bearing) : null;

      const stopTiming = computeVehicleDelayAndStop(vp, tripId, timestamp, uid, String(label), lineName, vehicleType);
      const modelInfo = resolveVehicleModel(vehicleType, label, lineName, activeLabels);
      const courseCode = gtfsState.courseCodeMap.get(tripId) || (tripId ? tripId.slice(-5).padStart(5, '0') : '—');
      const finalDelay = tuInfo?.delay ?? stopTiming.delaySec;

      vehicles.push({
        id: uid,
        label: String(label),
        displayLabel: modelInfo.displayLabel,
        isCoupledEstimated: Boolean(modelInfo.isCoupledEstimated),
        courseCode,
        model: modelInfo.model,
        shortModel: modelInfo.shortModel,
        modelKey: modelInfo.modelKey,
        images: modelInfo.images || [],
        lowFloor: modelInfo.lowFloor,
        cardPay: modelInfo.cardPay,
        bikesAllowed: Boolean(trip?.bikesAllowed),
        isServiceToday,
        operator: modelInfo.operator,
        lengthM: modelInfo.lengthM,
        capacity: modelInfo.capacity,
        capacityDetail: modelInfo.capacityDetail,
        latitude: Number(pos.latitude),
        longitude: Number(pos.longitude),
        bearing,
        speed,
        timestamp,
        tripId,
        routeId,
        lineName,
        headsign,
        shapeId,
        vehicleType,
        routeColor: route?.color || null,
        currentStopId: stopTiming.normStopId,
        currentStopBaseId: stopTiming.currentStopBaseId,
        currentStopName: stopTiming.currentStopName,
        originStopName: stopTiming.originStopName,
        currentStopIdx: stopTiming.currentStopIdx,
        totalStops: stopTiming.totalStops,
        tripProgressPct: stopTiming.tripProgressPct,
        stopZone: stopTiming.stopZone,
        nextStopLon: stopTiming.nextStopLon,
        nextStopLat: stopTiming.nextStopLat,
        prevStopLon: stopTiming.prevStopLon,
        prevStopLat: stopTiming.prevStopLat,
        scheduledSegmentSec: stopTiming.scheduledSegmentSec,
        currentStatus: vp.currentStatus ?? null,
        delay: finalDelay
      });
    }

    // Prune stale vehicles from prevVehicleStopMap to prevent unbounded memory growth
    for (const key of prevVehicleStopMap.keys()) {
      if (!activeUids.has(key)) {
        prevVehicleStopMap.delete(key);
      }
    }

    lastSuccessPollAt = Date.now();
    rtError = null;

    latestSnapshot = {
      type: 'vehicles',
      timestamp: lastSuccessPollAt,
      feedTimestamp,
      count: vehicles.length,
      vehicles
    };
    latestSnapshotJson = JSON.stringify(latestSnapshot);

    broadcastSnapshot();
  } catch (err) {
    rtError = err.message;
    console.error(`[GTFS-RT] Poll error: ${err.message}`);
  } finally {
    isPolling = false;
  }
}

function closeAllSseClients() {
  for (const res of sseClients) {
    try {
      res.end();
    } catch {}
  }
  sseClients.clear();
}

module.exports = {
  sseClients,
  setWebSocketServer,
  clearPrevVehicleStops,
  computeVehicleDelayAndStop,
  pollRealtimeFeed,
  closeAllSseClients,
  getLatestSnapshot: () => latestSnapshot,
  getLatestSnapshotJson: () => latestSnapshotJson,
  getRealtimeStatus: () => ({
    lastPollAt,
    lastSuccessPollAt,
    lastPollStatus,
    etag: lastETag,
    lastModified,
    rtError,
    feedTimestamp: latestSnapshot.feedTimestamp
  })
};
