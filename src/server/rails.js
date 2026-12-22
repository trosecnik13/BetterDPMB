const fs = require('fs');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');
const {
  CACHE_DIR,
  OVERPASS_QUERY,
  TRAM_TRACKS_BRNO_FALLBACK_URL,
  TRAM_TRACKS_CACHE_PATH,
  TRACKS_MAX_AGE_MS
} = require('./config');
const { smoothPolylineChaikin, buildTramRailGraph } = require('./geo');

let tramTracksGeoJson = { type: 'FeatureCollection', features: [] };
let tramTracksGzipBuffer = null;
let tramTracksEtag = '"tracks-empty"';
let tramRailGraph = null;

function computeEtag(buf) {
  return `"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`;
}

function fetchOverpassFromUrl(endpointUrl) {
  return new Promise((resolve, reject) => {
    const body = 'data=' + encodeURIComponent(OVERPASS_QUERY);
    const req = https.request(
      endpointUrl,
      {
        method: 'POST',
        headers: {
          'User-Agent': 'BetterDPMB-Brno-Transit/1.0 (local)',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          Accept: 'application/json'
        },
        timeout: 45000
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const data = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== 200) {
            return reject(new Error(`Overpass HTTP ${res.statusCode}`));
          }
          try {
            const json = JSON.parse(data);
            resolve(json.elements || []);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Overpass timeout'));
    });
    req.write(body);
    req.end();
  });
}

async function fetchOverpassTramWays() {
  const endpoints = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];
  let lastErr;
  for (const ep of endpoints) {
    try {
      const elements = await fetchOverpassFromUrl(ep);
      if (elements && elements.length > 500) return elements;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
  throw lastErr || new Error('All Overpass endpoints failed');
}

async function ensureTramTracks() {
  await fs.promises.mkdir(CACHE_DIR, { recursive: true });

  let needDownload = true;
  try {
    const stat = await fs.promises.stat(TRAM_TRACKS_CACHE_PATH);
    if (Date.now() - stat.mtimeMs < TRACKS_MAX_AGE_MS && stat.size > 15000) {
      needDownload = false;
      const raw = await fs.promises.readFile(TRAM_TRACKS_CACHE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (
        parsed.source === 'osm' &&
        parsed.clientGeoJson &&
        Array.isArray(parsed.clientGeoJson.features) &&
        parsed.clientGeoJson.features.length > 400 &&
        Array.isArray(parsed.graphFeatures)
      ) {
        tramTracksGeoJson = parsed.clientGeoJson;
        const jsonBuf = Buffer.from(JSON.stringify(tramTracksGeoJson));
        tramTracksGzipBuffer = zlib.gzipSync(jsonBuf);
        tramTracksEtag = computeEtag(tramTracksGzipBuffer);
        tramRailGraph = buildTramRailGraph(parsed.graphFeatures);
        console.log(
          `[Rails] Loaded ${tramTracksGeoJson.features.length} exact OSM tram track ways (${tramRailGraph.nodes.length} graph nodes) from cache`
        );
        return;
      }
    }
  } catch {
    needDownload = true;
  }

  if (needDownload) {
    console.log('[Rails] Downloading exact Brno OSM railway=tram tracks via Overpass...');
    const clientFeatures = [];
    const graphFeatures = [];

    try {
      const elements = await fetchOverpassTramWays();
      for (const el of elements) {
        if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
        const tags = el.tags || {};
        if (tags.service === 'yard') continue;
        if (tags.abandoned || tags.disused || tags.razed || tags.construction || tags.proposed) continue;

        const rawCoords = el.geometry.map((pt) => [
          Math.round(pt.lon * 1e6) / 1e6,
          Math.round(pt.lat * 1e6) / 1e6
        ]);
        const ms = Number.parseInt(String(tags.maxspeed || ''), 10);
        const maxspeed = Number.isFinite(ms) && ms > 0 ? ms : 50;

        let preferredDir = 0;
        if (tags.oneway === '-1' || tags['railway:preferred_direction'] === 'backward') {
          preferredDir = -1;
        } else if (tags.oneway === 'yes' || tags['railway:preferred_direction'] === 'forward') {
          preferredDir = 1;
        }

        const smoothed = smoothPolylineChaikin(rawCoords);
        clientFeatures.push({
          type: 'Feature',
          id: el.id,
          properties: {
            osmId: el.id,
            maxspeed,
            preferredDir,
            service: tags.service || 'main',
            voltage: tags.voltage || '600',
            gauge: tags.gauge || '1435',
            name: tags.name || '',
            source: 'osm'
          },
          geometry: {
            type: 'LineString',
            coordinates: smoothed
          }
        });

        graphFeatures.push({
          rawCoords,
          nodes: Array.isArray(el.nodes) ? el.nodes : [],
          preferredDir,
          maxspeed
        });
      }
      console.log(`[Rails] Fetched & smoothed ${clientFeatures.length} exact OSM tram track ways`);
    } catch (err) {
      console.warn(`[Rails] Overpass failed (${err.message}), falling back to GIS Brno Tram_trate (uncached)...`);
      const res = await fetch(TRAM_TRACKS_BRNO_FALLBACK_URL, {
        headers: { 'User-Agent': 'BetterDPMB/1.0' },
        signal: AbortSignal.timeout(15000)
      });
      if (res.ok) {
        const gj = await res.json();
        for (const f of gj.features || []) {
          if (f.geometry?.type === 'LineString' && f.geometry.coordinates?.length >= 2) {
            const rawCoords = f.geometry.coordinates.map(([lon, lat]) => [
              Math.round(lon * 1e6) / 1e6,
              Math.round(lat * 1e6) / 1e6
            ]);
            clientFeatures.push({
              type: 'Feature',
              properties: { source: 'tram_trate', maxspeed: 50, preferredDir: 0, service: 'main' },
              geometry: {
                type: 'LineString',
                coordinates: smoothPolylineChaikin(rawCoords)
              }
            });
            graphFeatures.push({ rawCoords, nodes: [], preferredDir: 0, maxspeed: 50 });
          }
        }
      }
    }

    if (clientFeatures.length > 0) {
      tramTracksGeoJson = { type: 'FeatureCollection', features: clientFeatures };
      const jsonBuf = Buffer.from(JSON.stringify(tramTracksGeoJson));
      tramTracksGzipBuffer = zlib.gzipSync(jsonBuf);
      tramTracksEtag = computeEtag(tramTracksGzipBuffer);
      tramRailGraph = buildTramRailGraph(graphFeatures);
      console.log(
        `[Rails] Built directional tram rail graph with ${tramRailGraph.nodes.length} nodes from ${graphFeatures.length} segments`
      );

      if (graphFeatures.length > 400 && clientFeatures[0]?.properties?.source === 'osm') {
        const cacheObj = {
          source: 'osm',
          savedAt: Date.now(),
          clientGeoJson: tramTracksGeoJson,
          graphFeatures
        };
        await fs.promises.writeFile(TRAM_TRACKS_CACHE_PATH, JSON.stringify(cacheObj));
      }
    }
  }
}

module.exports = {
  ensureTramTracks,
  getTramTracksGeoJson: () => tramTracksGeoJson,
  getTramTracksGzipBuffer: () => tramTracksGzipBuffer,
  getTramTracksEtag: () => tramTracksEtag,
  getTramRailGraph: () => tramRailGraph
};
