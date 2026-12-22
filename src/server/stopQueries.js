const { gtfsState, extractBaseStopId, formatSecToHHMM, getPragueTimeInfo } = require('./gtfs');
const { resolveLineName } = require('./fleet');
const { getStopStats, getRecentStopSamples } = require('./db');
const { getLatestSnapshot } = require('./realtime');
const { normalizeFold } = require('./geo');

function buildTripTimetable(tripId) {
  const entries = gtfsState.tripTimetablesMap.get(tripId);
  if (!entries) return null;

  const trip = gtfsState.tripsMap.get(tripId);
  const route = trip?.routeId ? gtfsState.routesMap.get(trip.routeId) : null;
  const lineName = resolveLineName(route, trip?.routeId);
  const snapshot = getLatestSnapshot();
  const activeVeh = snapshot.vehicles.find((v) => v.tripId === tripId);
  const delaySec = activeVeh?.delay ?? null;

  const stops = entries.map(([stopId, depSec, arrSec], index) => {
    const st = gtfsState.stopsInfoMap.get(stopId);
    const baseId = st?.baseId || extractBaseStopId(stopId);
    const estimatedSec = depSec !== null && delaySec !== null ? depSec + delaySec : null;
    const isCurrent =
      activeVeh &&
      (activeVeh.currentStopId === stopId || (activeVeh.currentStopBaseId && activeVeh.currentStopBaseId === baseId));

    return {
      index,
      stopId,
      baseId,
      stopName: st?.name || stopId,
      zone: st?.zone || '100',
      lon: st?.lon ?? null,
      lat: st?.lat ?? null,
      scheduledTime: formatSecToHHMM(depSec ?? arrSec),
      estimatedTime: estimatedSec !== null ? formatSecToHHMM(estimatedSec) : null,
      depSec,
      isCurrent: Boolean(isCurrent)
    };
  });

  const jrbrnoUrl =
    lineName && lineName !== '?'
      ? `https://jrbrno.cz/L${encodeURIComponent(lineName)}`
      : 'https://jrbrno.cz/';

  return {
    tripId,
    lineName,
    headsign: trip?.headsign || '',
    courseCode: gtfsState.courseCodeMap.get(tripId) || '',
    delaySec,
    jrbrnoUrl,
    stops
  };
}

function buildStopDetail(rawStopId) {
  const stopId = extractBaseStopId(rawStopId);
  const stopMeta = gtfsState.baseStopsMap.get(stopId);
  const allRows = getStopStats(stopId);
  const tramRows = allRows.filter((r) => r.vehicle_type === 'tram');
  const selectedRows = tramRows.length > 0 ? tramRows : allRows;

  const lines = selectedRows.map((r) => ({
    lineName: r.line_name,
    vehicleType: r.vehicle_type,
    sampleCount: r.sample_count,
    avgDelaySec: Math.round(r.avg_delay_sec),
    minDelaySec: r.min_delay_sec,
    maxDelaySec: r.max_delay_sec,
    lastUpdated: r.last_updated
  }));

  let totalSamples = 0;
  let weightedSum = 0;
  for (const l of lines) {
    totalSamples += l.sampleCount;
    weightedSum += l.avgDelaySec * l.sampleCount;
  }

  const recentSamples = getRecentStopSamples(stopId);

  const nowPrague = getPragueTimeInfo(Math.floor(Date.now() / 1000)).secOfDay;
  const approachingVehicles = [];
  const snapshot = getLatestSnapshot();

  for (const v of snapshot.vehicles) {
    if (!v.tripId) continue;
    const tt = gtfsState.tripTimetablesMap.get(v.tripId);
    if (!tt) continue;
    const startIdx = v.currentStopIdx !== null && v.currentStopIdx !== undefined ? v.currentStopIdx : 0;
    for (let i = startIdx; i < Math.min(tt.length, startIdx + 8); i++) {
      if (extractBaseStopId(tt[i][0]) === stopId) {
        const depSec = tt[i][1] ?? tt[i][2];
        if (depSec !== null) {
          const estSec = depSec + (v.delay || 0);
          let etaSec = estSec - nowPrague;
          if (etaSec < -43200) etaSec += 86400;
          if (etaSec >= -60 && etaSec <= 2700) {
            approachingVehicles.push({
              vehicleId: v.id,
              tripId: v.tripId,
              lineName: v.lineName,
              vehicleType: v.vehicleType,
              headsign: v.headsign,
              displayLabel: v.displayLabel,
              shortModel: v.shortModel,
              capacity: v.capacity,
              routeColor: v.routeColor,
              delaySec: v.delay || 0,
              stopsAway: i - startIdx,
              etaMin: Math.max(0, Math.round(etaSec / 60)),
              scheduledTime: formatSecToHHMM(depSec),
              estimatedTime: formatSecToHHMM(estSec)
            });
          }
        }
        break;
      }
    }
  }
  approachingVehicles.sort((a, b) => a.etaMin - b.etaMin);

  return {
    stopId,
    stopName: stopMeta?.name || allRows[0]?.stop_name || stopId,
    zone: stopMeta?.zone || '100',
    lon: stopMeta?.lon ?? null,
    lat: stopMeta?.lat ?? null,
    totalSamples,
    overallAvgDelaySec: totalSamples > 0 ? Math.round(weightedSum / totalSamples) : 0,
    lines,
    recentSamples,
    transfers: gtfsState.transfersByStop.get(stopId) || [],
    approachingVehicles: approachingVehicles.slice(0, 12)
  };
}

function findStopByQuery(stopQuery) {
  const q = normalizeFold(stopQuery).trim();
  if (!q) return null;
  if (gtfsState.baseStopsMap.has(stopQuery)) {
    return gtfsState.baseStopsMap.get(stopQuery);
  }
  let best = null;
  let bestScore = -1;
  for (const s of gtfsState.baseStopsMap.values()) {
    const folded = normalizeFold(s.name);
    let score = -1;
    if (folded === q) score = 1000;
    else if (folded.startsWith(q)) score = 500 - folded.length;
    else if (folded.includes(q)) score = 200 - folded.length;
    if (score >= 0) {
      if (s.isTram) score += 25;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
  }
  return best;
}

module.exports = {
  buildTripTimetable,
  buildStopDetail,
  findStopByQuery
};
