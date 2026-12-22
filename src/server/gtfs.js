const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { parse } = require('csv-parse');
const {
  CACHE_DIR,
  GTFS_STATIC_URL,
  GTFS_ZIP_PATH,
  GTFS_PARSED_CACHE_PATH,
  CACHE_MAX_AGE_MS
} = require('./config');
const { douglasPeucker, routeTramStopSequence, normalizeFold } = require('./geo');
const { ensureDpmbFleetImages } = require('./fleet');
const { ensureTramTracks, getTramRailGraph } = require('./rails');

const state = {
  routesMap: new Map(),
  tripsMap: new Map(),
  routeFallbackMap: new Map(),
  stopsInfoMap: new Map(),
  baseStopsMap: new Map(),
  sortedBrnoStopCandidates: [],
  tripTimetablesMap: new Map(),
  courseCodeMap: new Map(),
  calendarRows: [],
  calendarDateRows: [],
  transfersByStop: new Map(),
  hourlyScheduleProfile: new Array(24).fill(0),
  hourlyProfileDateKey: null,
  shapesGeoJson: { type: 'FeatureCollection', features: [] },
  shapesMap: new Map(),
  shapesGzipBuffer: null,
  shapesEtag: '"shapes-empty"',
  gtfsReady: false,
  gtfsLastLoadedAt: null,
  gtfsError: null
};

function computeEtag(buf) {
  return `"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`;
}

function parseCsvBuffer(buffer, onRecord, columns = true) {
  return new Promise((resolve, reject) => {
    const parser = parse({
      columns,
      skip_empty_lines: true,
      bom: true,
      trim: true,
      relax_quotes: true,
      relax_column_count: true
    });

    parser.on('readable', () => {
      let record;
      while ((record = parser.read()) !== null) {
        onRecord(record);
      }
    });
    parser.on('error', reject);
    parser.on('end', resolve);

    parser.write(buffer);
    parser.end();
  });
}

function parseGtfsTimeSec(timeStr) {
  if (!timeStr) return null;
  const parts = timeStr.split(':');
  if (parts.length < 2) return null;
  const h = Number.parseInt(parts[0], 10);
  const m = Number.parseInt(parts[1], 10);
  const s = parts[2] ? Number.parseInt(parts[2], 10) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 3600 + m * 60 + (Number.isFinite(s) ? s : 0);
}

function normalizeRtStopId(rtStopId) {
  if (!rtStopId) return '';
  return String(rtStopId)
    .trim()
    .replace(/^U0+(\d+)/i, 'U$1')
    .replace(/Z0+(\d+)$/i, 'Z$1');
}

function extractBaseStopId(stopId) {
  return String(stopId || '').replace(/(?:Z\d+|N\d+)$/i, '');
}

function formatSecToHHMM(sec) {
  if (sec === null || sec === undefined) return '--:--';
  const h = Math.floor(sec / 3600) % 24;
  const m = Math.floor((sec % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const pragueFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Prague',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

const pragueCalFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Prague',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short'
});
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function getPragueTimeInfo(unixSeconds) {
  const parts = pragueFormatter.formatToParts(new Date(unixSeconds * 1000));
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const h = Number.parseInt(map.hour, 10) % 24;
  const m = Number.parseInt(map.minute, 10);
  const s = Number.parseInt(map.second, 10);
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    secOfDay: h * 3600 + m * 60 + s
  };
}

function getActiveServiceIdsForDate(dateObj = new Date()) {
  const parts = pragueCalFormatter.formatToParts(dateObj);
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  const todayYmd = `${m.year}${m.month}${m.day}`;
  const wdIdx = Math.max(0, WEEKDAY_KEYS.indexOf(String(m.weekday || '').toLowerCase().slice(0, 3)));

  const active = new Set();
  for (const c of state.calendarRows) {
    if (c.days[wdIdx] === 1 && c.startDate <= todayYmd && todayYmd <= c.endDate) {
      active.add(c.serviceId);
    }
  }
  for (const ex of state.calendarDateRows) {
    if (ex.date === todayYmd) {
      if (ex.exceptionType === 1) active.add(ex.serviceId);
      else if (ex.exceptionType === 2) active.delete(ex.serviceId);
    }
  }
  return active;
}

function computeHourlyScheduleProfile(dateObj = new Date()) {
  const profile = new Array(24).fill(0);
  const activeServices = getActiveServiceIdsForDate(dateObj);
  for (const [tripId, tripObj] of state.tripsMap.entries()) {
    if (activeServices.size > 0 && tripObj.serviceId && !activeServices.has(tripObj.serviceId)) continue;
    const tt = state.tripTimetablesMap.get(tripId);
    if (!tt || tt.length === 0) continue;
    const startSec = tt[0][1] ?? tt[0][2];
    if (startSec === null || startSec === undefined) continue;
    const hour = Math.floor(startSec / 3600) % 24;
    if (hour >= 0 && hour < 24) profile[hour]++;
  }
  return profile;
}

function getFreshHourlyScheduleProfile() {
  const todayKey = getPragueTimeInfo(Math.floor(Date.now() / 1000)).dateKey;
  if (state.hourlyProfileDateKey !== todayKey && state.tripsMap.size > 0) {
    state.hourlyScheduleProfile = computeHourlyScheduleProfile(new Date());
    state.hourlyProfileDateKey = todayKey;
  }
  return state.hourlyScheduleProfile;
}

function buildSortedStopCandidates(baseStopsMap) {
  const stopCandidates = [];
  for (const s of baseStopsMap.values()) {
    if (!s.name || s.name.length < 4 || !s.lon || !s.lat) continue;
    if (s.lon < 16.45 || s.lon > 16.75 || s.lat < 49.10 || s.lat > 49.30) continue;
    stopCandidates.push({ stop: s, folded: normalizeFold(s.name) });
  }
  stopCandidates.sort((a, b) => {
    if (a.folded.length !== b.folded.length) return b.folded.length - a.folded.length;
    return (b.stop.isTram ? 1 : 0) - (a.stop.isTram ? 1 : 0);
  });
  return stopCandidates;
}

async function ensureGtfsZip() {
  await fs.promises.mkdir(CACHE_DIR, { recursive: true });

  let needDownload = true;
  try {
    const stat = await fs.promises.stat(GTFS_ZIP_PATH);
    const ageMs = Date.now() - stat.mtimeMs;
    if (ageMs < CACHE_MAX_AGE_MS && stat.size > 10000) {
      needDownload = false;
      console.log(
        `[GTFS] Using cached gtfs.zip (age: ${(ageMs / 3600000).toFixed(1)}h, size: ${(stat.size / 1048576).toFixed(2)} MB)`
      );
    } else {
      console.log('[GTFS] Cached gtfs.zip is older than 24h, refreshing...');
    }
  } catch {
    console.log('[GTFS] No local gtfs.zip cache found, downloading...');
  }

  if (!needDownload) return GTFS_ZIP_PATH;

  try {
    const res = await fetch(GTFS_STATIC_URL, {
      headers: { 'User-Agent': 'BetterDPMB/1.0' },
      signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const tmpPath = `${GTFS_ZIP_PATH}.tmp`;
    await fs.promises.writeFile(tmpPath, buf);
    await fs.promises.rename(tmpPath, GTFS_ZIP_PATH);
    console.log(`[GTFS] Downloaded gtfs.zip (${(buf.length / 1048576).toFixed(2)} MB)`);
  } catch (err) {
    if (fs.existsSync(GTFS_ZIP_PATH)) {
      console.warn(`[GTFS] Download failed (${err.message}), falling back to cached gtfs.zip`);
    } else {
      throw err;
    }
  }
  return GTFS_ZIP_PATH;
}

async function loadStaticGtfs() {
  const startTime = Date.now();
  await Promise.all([ensureDpmbFleetImages(), ensureTramTracks(), ensureGtfsZip()]);

  const zipStat = await fs.promises.stat(GTFS_ZIP_PATH);
  let useParsedCache = false;
  try {
    const parsedStat = await fs.promises.stat(GTFS_PARSED_CACHE_PATH);
    if (parsedStat.mtimeMs >= zipStat.mtimeMs && parsedStat.size > 1000) {
      useParsedCache = true;
    }
  } catch {
    useParsedCache = false;
  }

  if (useParsedCache) {
    try {
      console.log('[GTFS] Loading parsed GTFS cache from disk...');
      const raw = await fs.promises.readFile(GTFS_PARSED_CACHE_PATH, 'utf8');
      const data = JSON.parse(raw);

      state.routesMap = new Map(Object.entries(data.routes));
      state.tripsMap = new Map(Object.entries(data.trips));
      state.routeFallbackMap = new Map(Object.entries(data.routeFallbacks || {}));
      state.stopsInfoMap = new Map(Object.entries(data.stopsInfo || {}));
      state.baseStopsMap = new Map(Object.entries(data.baseStops || {}));
      state.sortedBrnoStopCandidates = buildSortedStopCandidates(state.baseStopsMap);
      state.tripTimetablesMap = new Map(Object.entries(data.tripTimetables || {}));
      state.courseCodeMap = new Map(Object.entries(data.courseCodes || {}));
      state.calendarRows = Array.isArray(data.calendarRows) ? data.calendarRows : [];
      state.calendarDateRows = Array.isArray(data.calendarDateRows) ? data.calendarDateRows : [];
      state.transfersByStop = new Map(Object.entries(data.transfersByStop || {}));
      state.shapesGeoJson = data.shapesGeoJson;
      state.shapesMap = new Map(state.shapesGeoJson.features.map((f) => [f.properties.shape_id, f]));
      state.shapesGzipBuffer = zlib.gzipSync(JSON.stringify(state.shapesGeoJson));
      state.shapesEtag = computeEtag(state.shapesGzipBuffer);
      state.hourlyProfileDateKey = null;
      getFreshHourlyScheduleProfile();

      state.gtfsReady = true;
      state.gtfsLastLoadedAt = Date.now();
      state.gtfsError = null;
      console.log(
        `[GTFS] Loaded from parsed cache in ${Date.now() - startTime}ms: ` +
          `${state.routesMap.size} routes, ${state.tripsMap.size} trips, ${state.shapesMap.size} shapes, ${state.baseStopsMap.size} stops`
      );
      return;
    } catch (err) {
      console.warn(`[GTFS] Failed to load parsed cache (${err.message}), re-parsing gtfs.zip...`);
    }
  }

  console.log('[GTFS] Extracting and parsing gtfs.zip...');
  const zip = new AdmZip(GTFS_ZIP_PATH);

  const routesEntry = zip.getEntry('routes.txt');
  const tripsEntry = zip.getEntry('trips.txt');
  const shapesEntry = zip.getEntry('shapes.txt');
  const stopsEntry = zip.getEntry('stops.txt');
  const stopTimesEntry = zip.getEntry('stop_times.txt');
  const apiEntry = zip.getEntry('api.txt');
  const calendarEntry = zip.getEntry('calendar.txt');
  const calendarDatesEntry = zip.getEntry('calendar_dates.txt');
  const transfersEntry = zip.getEntry('transfers.txt');

  if (!routesEntry || !tripsEntry || !stopsEntry || !stopTimesEntry) {
    throw new Error('Missing required GTFS files in gtfs.zip');
  }

  const nextCalendarRows = [];
  if (calendarEntry) {
    await parseCsvBuffer(calendarEntry.getData(), (c) => {
      if (!c.service_id) return;
      nextCalendarRows.push({
        serviceId: c.service_id,
        days: [
          c.sunday === '1' ? 1 : 0,
          c.monday === '1' ? 1 : 0,
          c.tuesday === '1' ? 1 : 0,
          c.wednesday === '1' ? 1 : 0,
          c.thursday === '1' ? 1 : 0,
          c.friday === '1' ? 1 : 0,
          c.saturday === '1' ? 1 : 0
        ],
        startDate: c.start_date || '19700101',
        endDate: c.end_date || '20991231'
      });
    });
  }

  const nextCalendarDateRows = [];
  if (calendarDatesEntry) {
    await parseCsvBuffer(calendarDatesEntry.getData(), (cd) => {
      if (!cd.service_id || !cd.date) return;
      nextCalendarDateRows.push({
        serviceId: cd.service_id,
        date: cd.date,
        exceptionType: Number.parseInt(cd.exception_type, 10) || 1
      });
    });
  }

  const nextRoutesMap = new Map();
  await parseCsvBuffer(routesEntry.getData(), (r) => {
    if (!r.route_id) return;
    nextRoutesMap.set(r.route_id, {
      routeId: r.route_id,
      shortName: r.route_short_name || r.route_id,
      longName: r.route_long_name || '',
      type: Number.parseInt(r.route_type, 10),
      color: r.route_color ? `#${r.route_color.replace('#', '')}` : null
    });
  });

  const nextTripsMap = new Map();
  const routeShapeCounts = new Map();
  const routeHeadsigns = new Map();

  await parseCsvBuffer(tripsEntry.getData(), (t) => {
    if (!t.trip_id) return;
    const tripObj = {
      routeId: t.route_id || '',
      serviceId: t.service_id || '',
      headsign: t.trip_headsign || '',
      shapeId: t.shape_id || '',
      wheelchairAccessible: t.wheelchair_accessible === '1',
      bikesAllowed: t.bikes_allowed === '1',
      exceptional: t.exceptional === '1'
    };
    nextTripsMap.set(t.trip_id, tripObj);

    if (tripObj.routeId && tripObj.headsign && !routeHeadsigns.has(tripObj.routeId)) {
      routeHeadsigns.set(tripObj.routeId, tripObj.headsign);
    }
  });

  const nextCourseCodeMap = new Map();
  if (apiEntry) {
    const apiLines = apiEntry.getData().toString('utf8').split(/\r?\n/);
    for (const line of apiLines) {
      const m = line.match(/:\s*([^/\s]+)\/(\d+)\s*=\s*(\d+)/);
      if (m) {
        const lineStr = m[1];
        const courseRaw = m[2];
        const tripId = m[3];
        const linePad = /^\d+$/.test(lineStr) ? lineStr.padStart(3, '0') : lineStr;
        const coursePad = courseRaw.length <= 2 ? courseRaw.padStart(2, '0') : courseRaw;
        nextCourseCodeMap.set(tripId, `${linePad}${courseRaw.length <= 2 ? coursePad : '/' + coursePad}`);
      }
    }
  }

  const nextStopsInfoMap = new Map();
  const nextBaseStopsMap = new Map();
  await parseCsvBuffer(stopsEntry.getData(), (s) => {
    if (!s.stop_id) return;
    const lat = Number.parseFloat(s.stop_lat);
    const lon = Number.parseFloat(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const rLon = Math.round(lon * 1e6) / 1e6;
    const rLat = Math.round(lat * 1e6) / 1e6;
    const baseId = extractBaseStopId(s.stop_id);

    nextStopsInfoMap.set(s.stop_id, {
      id: s.stop_id,
      baseId,
      name: s.stop_name || s.stop_id,
      lon: rLon,
      lat: rLat,
      zone: s.zone_id || ''
    });

    const isParent = s.location_type === '1' || s.stop_id === baseId;
    if (!nextBaseStopsMap.has(baseId) || isParent) {
      nextBaseStopsMap.set(baseId, {
        baseId,
        name: s.stop_name || s.stop_id,
        lon: rLon,
        lat: rLat,
        zone: s.zone_id || '',
        isTram: false
      });
    }
  });

  const rawTripStops = new Map();
  let tripIdx = -1;
  let stopIdIdx = -1;
  let seqIdx = -1;
  let arrIdx = -1;
  let depIdx = -1;
  let isHeader = true;

  await parseCsvBuffer(
    stopTimesEntry.getData(),
    (row) => {
      if (isHeader) {
        isHeader = false;
        tripIdx = row.indexOf('trip_id');
        stopIdIdx = row.indexOf('stop_id');
        seqIdx = row.indexOf('stop_sequence');
        arrIdx = row.indexOf('arrival_time');
        depIdx = row.indexOf('departure_time');
        return;
      }
      const tripId = row[tripIdx];
      const stopId = row[stopIdIdx];
      const seq = Number.parseInt(row[seqIdx], 10);
      if (!tripId || !stopId || !Number.isFinite(seq)) return;

      const arrSec = parseGtfsTimeSec(row[arrIdx]) ?? parseGtfsTimeSec(row[depIdx]);
      const depSec = parseGtfsTimeSec(row[depIdx]) ?? arrSec;

      let list = rawTripStops.get(tripId);
      if (!list) {
        list = [];
        rawTripStops.set(tripId, list);
      }
      list.push([seq, stopId, depSec, arrSec]);
    },
    false
  );

  const nextTripTimetablesMap = new Map();
  const features = [];
  const nextShapesMap = new Map();

  if (shapesEntry) {
    const rawShapes = new Map();
    await parseCsvBuffer(shapesEntry.getData(), (s) => {
      if (!s.shape_id) return;
      const lat = Number.parseFloat(s.shape_pt_lat);
      const lon = Number.parseFloat(s.shape_pt_lon);
      const seq = Number.parseInt(s.shape_pt_sequence, 10);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      let arr = rawShapes.get(s.shape_id);
      if (!arr) {
        arr = [];
        rawShapes.set(s.shape_id, arr);
      }
      arr.push({ seq: Number.isFinite(seq) ? seq : arr.length, lon, lat });
    });

    for (const [shapeId, pts] of rawShapes.entries()) {
      pts.sort((a, b) => a.seq - b.seq);
      const simplified = douglasPeucker(
        pts.map((p) => [p.lon, p.lat]),
        0.00002
      ).map(([lon, lat]) => [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6]);
      if (simplified.length < 2) continue;
      const feature = {
        type: 'Feature',
        id: shapeId,
        properties: { shape_id: shapeId },
        geometry: { type: 'LineString', coordinates: simplified }
      };
      features.push(feature);
      nextShapesMap.set(shapeId, feature);
    }
  }

  const patternToShapeId = new Map();
  const railPairCache = new Map();
  const tramPlatformsByBase = new Map();
  const tramRailGraph = getTramRailGraph();
  let patternCounter = 0;

  for (const [tripId, list] of rawTripStops.entries()) {
    list.sort((a, b) => a[0] - b[0]);

    const compactStops = [];
    for (let i = 0; i < list.length; i++) {
      compactStops.push([list[i][1], list[i][2], list[i][3]]);
    }
    nextTripTimetablesMap.set(tripId, compactStops);

    const tripObj = nextTripsMap.get(tripId);
    const route = tripObj?.routeId ? nextRoutesMap.get(tripObj.routeId) : null;
    const isTram = route?.type === 0;

    if (isTram) {
      for (const [stopId] of compactStops) {
        const baseId = extractBaseStopId(stopId);
        const b = nextBaseStopsMap.get(baseId);
        if (b) b.isTram = true;
        const st = nextStopsInfoMap.get(stopId);
        if (st && st.lon && st.lat) {
          let pts = tramPlatformsByBase.get(baseId);
          if (!pts) {
            pts = [];
            tramPlatformsByBase.set(baseId, pts);
          }
          pts.push([st.lon, st.lat]);
        }
      }
    }

    if (list.length < 2) continue;

    if (!tripObj?.shapeId || !nextShapesMap.has(tripObj.shapeId)) {
      const sig = `${isTram ? 'T' : 'R'}:${list.map((item) => item[1]).join(',')}`;
      let shapeId = patternToShapeId.get(sig);

      if (!shapeId) {
        const stopCoords = [];
        for (let i = 0; i < list.length; i++) {
          const st = nextStopsInfoMap.get(list[i][1]);
          if (st) {
            const pt = [st.lon, st.lat];
            const prev = stopCoords[stopCoords.length - 1];
            if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
              stopCoords.push(pt);
            }
          }
        }
        if (stopCoords.length < 2) continue;

        let finalCoords = stopCoords;
        if (isTram && tramRailGraph) {
          finalCoords = routeTramStopSequence(stopCoords, railPairCache, tramRailGraph);
        }

        patternCounter++;
        shapeId = `S_${patternCounter}`;
        patternToShapeId.set(sig, shapeId);

        const simplified = douglasPeucker(finalCoords, isTram ? 0.000007 : 0.000012);
        const feature = {
          type: 'Feature',
          id: shapeId,
          properties: { shape_id: shapeId },
          geometry: { type: 'LineString', coordinates: simplified }
        };
        features.push(feature);
        nextShapesMap.set(shapeId, feature);
      }

      if (tripObj) {
        tripObj.shapeId = shapeId;
      }
    }

    if (tripObj?.routeId && tripObj.shapeId) {
      let counts = routeShapeCounts.get(tripObj.routeId);
      if (!counts) {
        counts = new Map();
        routeShapeCounts.set(tripObj.routeId, counts);
      }
      counts.set(tripObj.shapeId, (counts.get(tripObj.shapeId) || 0) + 1);
    }
  }

  const nextRouteFallbackMap = new Map();
  for (const [routeId, counts] of routeShapeCounts.entries()) {
    let bestShapeId = '';
    let bestCount = -1;
    for (const [shapeId, count] of counts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestShapeId = shapeId;
      }
    }
    nextRouteFallbackMap.set(routeId, {
      shapeId: bestShapeId,
      headsign: routeHeadsigns.get(routeId) || ''
    });
  }

  const nextShapesGeoJson = { type: 'FeatureCollection', features };

  const nextTransfersByStop = new Map();
  if (transfersEntry) {
    await parseCsvBuffer(transfersEntry.getData(), (tr) => {
      if (!tr.from_stop_id || !tr.to_stop_id) return;
      const fromBase = extractBaseStopId(tr.from_stop_id);
      const toBase = extractBaseStopId(tr.to_stop_id);
      if (fromBase === toBase) return;
      const toMeta = nextBaseStopsMap.get(toBase);
      if (!toMeta) return;
      const minTimeSec = Number.parseInt(tr.min_transfer_time, 10) || 180;
      let arr = nextTransfersByStop.get(fromBase);
      if (!arr) {
        arr = [];
        nextTransfersByStop.set(fromBase, arr);
      }
      if (!arr.some((x) => x.toBaseId === toBase)) {
        arr.push({ toBaseId: toBase, toName: toMeta.name, minTimeSec });
      }
    });
  }

  for (const [baseId, pts] of tramPlatformsByBase.entries()) {
    const base = nextBaseStopsMap.get(baseId);
    if (!base || pts.length === 0) continue;
    let sumLon = 0;
    let sumLat = 0;
    for (const [lon, lat] of pts) {
      sumLon += lon;
      sumLat += lat;
    }
    base.lon = Math.round((sumLon / pts.length) * 1e6) / 1e6;
    base.lat = Math.round((sumLat / pts.length) * 1e6) / 1e6;
  }
  const hlnBase = nextBaseStopsMap.get('U1146');
  if (hlnBase) {
    hlnBase.lon = 16.61262;
    hlnBase.lat = 49.19136;
  }

  state.routesMap = nextRoutesMap;
  state.tripsMap = nextTripsMap;
  state.routeFallbackMap = nextRouteFallbackMap;
  state.stopsInfoMap = nextStopsInfoMap;
  state.baseStopsMap = nextBaseStopsMap;
  state.sortedBrnoStopCandidates = buildSortedStopCandidates(nextBaseStopsMap);
  state.tripTimetablesMap = nextTripTimetablesMap;
  state.courseCodeMap = nextCourseCodeMap;
  state.calendarRows = nextCalendarRows;
  state.calendarDateRows = nextCalendarDateRows;
  state.transfersByStop = nextTransfersByStop;
  state.shapesGeoJson = nextShapesGeoJson;
  state.shapesMap = nextShapesMap;
  state.shapesGzipBuffer = zlib.gzipSync(JSON.stringify(nextShapesGeoJson));
  state.shapesEtag = computeEtag(state.shapesGzipBuffer);
  state.hourlyProfileDateKey = null;
  getFreshHourlyScheduleProfile();

  state.gtfsReady = true;
  state.gtfsLastLoadedAt = Date.now();
  state.gtfsError = null;

  console.log(
    `[GTFS] Parsed in ${Date.now() - startTime}ms: ` +
      `${state.routesMap.size} routes, ${state.tripsMap.size} trips, ${state.shapesMap.size} shapes, ${state.baseStopsMap.size} stops`
  );

  try {
    const cachePayload = {
      routes: Object.fromEntries(state.routesMap),
      trips: Object.fromEntries(state.tripsMap),
      routeFallbacks: Object.fromEntries(state.routeFallbackMap),
      stopsInfo: Object.fromEntries(state.stopsInfoMap),
      baseStops: Object.fromEntries(state.baseStopsMap),
      tripTimetables: Object.fromEntries(state.tripTimetablesMap),
      courseCodes: Object.fromEntries(state.courseCodeMap),
      calendarRows: state.calendarRows,
      calendarDateRows: state.calendarDateRows,
      transfersByStop: Object.fromEntries(state.transfersByStop),
      shapesGeoJson: state.shapesGeoJson
    };
    await fs.promises.writeFile(GTFS_PARSED_CACHE_PATH, JSON.stringify(cachePayload));
    console.log('[GTFS] Saved parsed GTFS v6 cache to disk');
  } catch (err) {
    console.warn(`[GTFS] Could not write parsed cache: ${err.message}`);
  }
}

module.exports = {
  gtfsState: state,
  parseGtfsTimeSec,
  normalizeRtStopId,
  extractBaseStopId,
  formatSecToHHMM,
  getPragueTimeInfo,
  getActiveServiceIdsForDate,
  getFreshHourlyScheduleProfile,
  buildSortedStopCandidates,
  loadStaticGtfs
};
