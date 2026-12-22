const express = require('express');
const { PUBLIC_DIR, ADMIN_TOKEN, GEMINI_MODEL } = require('./config');
const {
  isReady: isDbReady,
  getAllStopStats,
  getSamplesCount,
  getTramLineAggregates,
  clearAllStats,
  clearStopStats
} = require('./db');
const {
  gtfsState,
  extractBaseStopId,
  getPragueTimeInfo,
  getFreshHourlyScheduleProfile
} = require('./gtfs');
const {
  getTramTracksGeoJson,
  getTramTracksGzipBuffer,
  getTramTracksEtag
} = require('./rails');
const {
  sseClients,
  clearPrevVehicleStops,
  getLatestSnapshot,
  getLatestSnapshotJson,
  getRealtimeStatus
} = require('./realtime');
const { getDisruptionsState } = require('./disruptions');
const { buildTripTimetable, buildStopDetail } = require('./stopQueries');
const { handleAiChat } = require('./ai');

function checkAdminAccess(req, res) {
  if (!ADMIN_TOKEN) return true;
  const provided =
    String(req.headers['x-admin-token'] || '').trim() ||
    String(req.headers.authorization || '')
      .replace(/^Bearer\s+/i, '')
      .trim();
  if (provided !== ADMIN_TOKEN) {
    res.status(403).json({
      error: 'Mazání statistik je chráněno ADMIN_TOKENem.'
    });
    return false;
  }
  return true;
}

function registerRoutes(app) {
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.use(express.json({ limit: '64kb' }));
  app.use(express.static(PUBLIC_DIR));

  app.get('/api/status', (req, res) => {
    const snapshot = getLatestSnapshot();
    res.json({
      gtfsReady: gtfsState.gtfsReady,
      gtfsLastLoadedAt: gtfsState.gtfsLastLoadedAt,
      gtfsError: gtfsState.gtfsError,
      counts: {
        routes: gtfsState.routesMap.size,
        trips: gtfsState.tripsMap.size,
        shapes: gtfsState.shapesMap.size,
        tramTracks: getTramTracksGeoJson().features.length,
        stops: gtfsState.baseStopsMap.size,
        vehicles: snapshot.count
      },
      realtime: getRealtimeStatus()
    });
  });

  app.get('/api/vehicles', (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(getLatestSnapshotJson());
  });

  app.get('/api/shapes', (req, res) => {
    if (!gtfsState.gtfsReady) return res.status(503).json({ error: 'Static GTFS is still loading' });
    const etag = gtfsState.shapesEtag;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    const acceptEncoding = req.headers['accept-encoding'] || '';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (gtfsState.shapesGzipBuffer && acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(gtfsState.shapesGzipBuffer);
    }
    return res.json(gtfsState.shapesGeoJson);
  });

  app.get('/api/shapes/:shapeId', (req, res) => {
    const feature = gtfsState.shapesMap.get(req.params.shapeId);
    if (!feature) return res.status(404).json({ error: 'Shape not found' });
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.json(feature);
  });

  app.get('/api/tram-tracks', (req, res) => {
    const etag = getTramTracksEtag();
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    const acceptEncoding = req.headers['accept-encoding'] || '';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const gz = getTramTracksGzipBuffer();
    if (gz && acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(gz);
    }
    return res.json(getTramTracksGeoJson());
  });

  app.get('/api/stops', (req, res) => {
    if (!gtfsState.gtfsReady) return res.status(503).json({ error: 'Static GTFS is still loading' });

    const mode = String(req.query.mode || 'tram') === 'all' ? 'all' : 'tram';
    const statsRows = getAllStopStats(mode);
    const statsByStop = new Map();
    for (const row of statsRows) {
      let agg = statsByStop.get(row.stop_norm_id);
      if (!agg) {
        agg = { totalSamples: 0, sumDelay: 0 };
        statsByStop.set(row.stop_norm_id, agg);
      }
      agg.totalSamples += row.sample_count;
      agg.sumDelay += row.sum_delay_sec;
    }

    const features = [];
    for (const stop of gtfsState.baseStopsMap.values()) {
      const inBrno = stop.lon >= 16.45 && stop.lon <= 16.75 && stop.lat >= 49.10 && stop.lat <= 49.30;
      if (mode === 'tram') {
        if (!stop.isTram && !statsByStop.has(stop.baseId)) continue;
      } else if (!inBrno && !statsByStop.has(stop.baseId)) {
        continue;
      }
      const agg = statsByStop.get(stop.baseId);
      const avgDelaySec = agg && agg.totalSamples > 0 ? Math.round(agg.sumDelay / agg.totalSamples) : null;
      features.push({
        type: 'Feature',
        id: stop.baseId,
        properties: {
          stopId: stop.baseId,
          name: stop.name,
          zone: stop.zone,
          isTram: stop.isTram,
          sampleCount: agg ? agg.totalSamples : 0,
          avgDelaySec
        },
        geometry: {
          type: 'Point',
          coordinates: [stop.lon, stop.lat]
        }
      });
    }

    res.json({ type: 'FeatureCollection', features });
  });

  app.get('/api/trips/:tripId/timetable', (req, res) => {
    const data = buildTripTimetable(req.params.tripId);
    if (!data) {
      return res.status(404).json({ error: 'Timetable not found for tripId' });
    }
    return res.json(data);
  });

  app.get('/api/stats/stops', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const mode = String(req.query.mode || 'tram') === 'all' ? 'all' : 'tram';
    const rows = getAllStopStats(mode);

    const grouped = new Map();
    for (const r of rows) {
      if (q && !r.stop_name.toLowerCase().includes(q) && !r.line_name.toLowerCase().includes(q)) continue;
      let entry = grouped.get(r.stop_norm_id);
      if (!entry) {
        const stopMeta = gtfsState.baseStopsMap.get(r.stop_norm_id);
        entry = {
          stopId: r.stop_norm_id,
          stopName: r.stop_name,
          lon: stopMeta?.lon ?? null,
          lat: stopMeta?.lat ?? null,
          totalSamples: 0,
          sumDelaySec: 0,
          overallAvgDelaySec: 0,
          lines: []
        };
        grouped.set(r.stop_norm_id, entry);
      }
      entry.totalSamples += r.sample_count;
      entry.sumDelaySec += r.sum_delay_sec;
      entry.lines.push({
        lineName: r.line_name,
        vehicleType: r.vehicle_type,
        sampleCount: r.sample_count,
        avgDelaySec: Math.round(r.avg_delay_sec),
        minDelaySec: r.min_delay_sec,
        maxDelaySec: r.max_delay_sec
      });
    }

    const stops = [];
    for (const s of grouped.values()) {
      s.overallAvgDelaySec = s.totalSamples > 0 ? Math.round(s.sumDelaySec / s.totalSamples) : 0;
      s.lines.sort((a, b) => {
        const na = Number.parseInt(a.lineName, 10);
        const nb = Number.parseInt(b.lineName, 10);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return a.lineName.localeCompare(b.lineName);
      });
      delete s.sumDelaySec;
      stops.push(s);
    }

    stops.sort((a, b) => b.totalSamples - a.totalSamples);
    res.json({ count: stops.length, mode, stops: stops.slice(0, 120) });
  });

  app.get('/api/stats/stops/:stopId', (req, res) => {
    res.json(buildStopDetail(req.params.stopId));
  });

  app.delete('/api/stats/stops', (req, res) => {
    if (!checkAdminAccess(req, res)) return;
    if (!isDbReady()) return res.status(503).json({ error: 'Database not ready' });
    try {
      const result = clearAllStats();
      clearPrevVehicleStops();
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/stats/stops/:stopId', (req, res) => {
    if (!checkAdminAccess(req, res)) return;
    if (!isDbReady()) return res.status(503).json({ error: 'Database not ready' });
    const stopId = extractBaseStopId(req.params.stopId);
    try {
      const result = clearStopStats(stopId);
      res.json({ ok: true, stopId, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/analytics', (req, res) => {
    const vehicles = getLatestSnapshot().vehicles || [];
    const trams = vehicles.filter((v) => v.vehicleType === 'tram');

    const delayBuckets = { onTime: 0, slight1to3: 0, moderate3to5: 0, heavyOver5: 0 };
    const speedBuckets = { stopped: 0, slow1to15: 0, medium15to35: 0, fastOver35: 0 };
    let totalTramCapacity = 0;
    let tramDelaySum = 0;
    let tramDelayCount = 0;

    const fleetMap = new Map();
    const lineLiveMap = new Map();
    const speedSums = { tram: [0, 0], trolleybus: [0, 0], bus: [0, 0], train: [0, 0] };

    for (const v of vehicles) {
      const kmh = v.speed !== null && v.speed !== undefined ? v.speed * 3.6 : null;
      if (kmh !== null && kmh > 0.5 && speedSums[v.vehicleType]) {
        speedSums[v.vehicleType][0] += kmh;
        speedSums[v.vehicleType][1]++;
      }
      if (v.delay !== null && v.delay !== undefined) {
        if (v.delay <= 60) delayBuckets.onTime++;
        else if (v.delay <= 180) delayBuckets.slight1to3++;
        else if (v.delay <= 300) delayBuckets.moderate3to5++;
        else delayBuckets.heavyOver5++;
      }
    }

    for (const t of trams) {
      totalTramCapacity += t.capacity || 0;
      const tKmh = t.speed !== null && t.speed !== undefined ? t.speed * 3.6 : 0;
      if (tKmh <= 1) speedBuckets.stopped++;
      else if (tKmh <= 15) speedBuckets.slow1to15++;
      else if (tKmh <= 35) speedBuckets.medium15to35++;
      else speedBuckets.fastOver35++;

      if (t.delay !== null && t.delay !== undefined) {
        tramDelaySum += t.delay;
        tramDelayCount++;
      }

      const fk = t.shortModel || t.model;
      let fEntry = fleetMap.get(fk);
      if (!fEntry) {
        fEntry = {
          shortModel: fk,
          model: t.model,
          count: 0,
          totalCapacity: 0,
          imageUrl: t.images?.[0] || null
        };
        fleetMap.set(fk, fEntry);
      }
      fEntry.count++;
      fEntry.totalCapacity += t.capacity || 0;

      let lEntry = lineLiveMap.get(t.lineName);
      if (!lEntry) {
        lEntry = {
          lineName: t.lineName,
          activeCount: 0,
          totalCapacity: 0,
          delaySum: 0,
          delayCount: 0,
          maxDelaySec: 0,
          color: t.routeColor
        };
        lineLiveMap.set(t.lineName, lEntry);
      }
      lEntry.activeCount++;
      lEntry.totalCapacity += t.capacity || 0;
      if (t.delay !== null && t.delay !== undefined) {
        lEntry.delaySum += t.delay;
        lEntry.delayCount++;
        if (t.delay > lEntry.maxDelaySec) lEntry.maxDelaySec = t.delay;
      }
    }

    const totalDbSamples = getSamplesCount();
    const dbLineRows = getTramLineAggregates();
    const dbByLine = new Map(dbLineRows.map((r) => [r.line_name, r]));

    const lineStats = [];
    for (const l of lineLiveMap.values()) {
      const dbRow = dbByLine.get(l.lineName);
      const liveAvg = l.delayCount > 0 ? Math.round(l.delaySum / l.delayCount) : 0;
      const dbAvg = dbRow && dbRow.samples > 0 ? Math.round(dbRow.sum_delay / dbRow.samples) : liveAvg;
      lineStats.push({
        lineName: l.lineName,
        activeCount: l.activeCount,
        totalCapacity: l.totalCapacity,
        avgDelaySec: liveAvg,
        dbAvgDelaySec: dbAvg,
        dbSamples: dbRow ? dbRow.samples : 0,
        maxDelaySec: l.maxDelaySec,
        color: l.color || '#d40000'
      });
    }
    lineStats.sort((a, b) => {
      const na = Number.parseInt(a.lineName, 10);
      const nb = Number.parseInt(b.lineName, 10);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return a.lineName.localeCompare(b.lineName);
    });

    const fastestTrams = trams
      .filter((t) => t.speed !== null && t.speed > 0.5)
      .sort((a, b) => b.speed - a.speed)
      .slice(0, 5)
      .map((t) => ({
        id: t.id,
        lineName: t.lineName,
        displayLabel: t.displayLabel,
        shortModel: t.shortModel,
        headsign: t.headsign,
        speedKmh: Math.round(t.speed * 3.6)
      }));

    const avgSpeeds = {};
    for (const [k, [sum, cnt]] of Object.entries(speedSums)) {
      avgSpeeds[k] = cnt > 0 ? Math.round((sum / cnt) * 10) / 10 : 0;
    }

    const totalDelayedMeasured =
      delayBuckets.onTime + delayBuckets.slight1to3 + delayBuckets.moderate3to5 + delayBuckets.heavyOver5;
    const currentHour = Math.floor(getPragueTimeInfo(Math.floor(Date.now() / 1000)).secOfDay / 3600) % 24;
    const tramTracks = getTramTracksGeoJson();

    res.json({
      summary: {
        totalVehicles: vehicles.length,
        activeTrams: trams.length,
        totalTramCapacity,
        onTimePct: totalDelayedMeasured > 0 ? Math.round((delayBuckets.onTime / totalDelayedMeasured) * 100) : 100,
        avgTramDelaySec: tramDelayCount > 0 ? Math.round(tramDelaySum / tramDelayCount) : 0,
        totalDbSamples,
        tramTrackFeatures: tramTracks.features.length,
        osmTracksActive: tramTracks.features[0]?.properties?.source === 'osm'
      },
      delayBuckets,
      speedBuckets,
      hourlyProfile: getFreshHourlyScheduleProfile(),
      currentHour,
      fleetComposition: Array.from(fleetMap.values()).sort((a, b) => b.count - a.count),
      lineStats,
      fastestTrams,
      avgSpeeds
    });
  });

  app.get('/api/disruptions', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getDisruptionsState());
  });

  app.get('/api/ai/status', (req, res) => {
    res.json({
      configured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      model: GEMINI_MODEL
    });
  });

  app.post('/api/ai/chat', handleAiChat);

  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    try {
      res.write(`data: ${getLatestSnapshotJson()}\n\n`);
    } catch {
      return;
    }
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      try {
        if (!res.writableEnded) {
          res.write(': heartbeat\n\n');
        } else {
          clearInterval(heartbeat);
          sseClients.delete(res);
        }
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });
}

module.exports = { registerRoutes };
