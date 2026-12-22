const path = require('path');
const fs = require('fs');

const ROOT_DIR = path.resolve(__dirname, '..', '..');

// Lightweight .env loader (no external dependency required)
function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[Config] Failed to load .env:', err.message);
  }
}

loadDotEnv();

const CACHE_DIR = path.join(ROOT_DIR, 'cache');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const FLEET_IMG_DIR = path.join(PUBLIC_DIR, 'images', 'fleet');

module.exports = {
  ROOT_DIR,
  PUBLIC_DIR,
  CACHE_DIR,
  FLEET_IMG_DIR,
  PORT: Number.parseInt(process.env.PORT || '3000', 10) || 3000,
  ADMIN_TOKEN: (process.env.ADMIN_TOKEN || '').trim(),
  GEMINI_MODEL: (process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim(),
  AI_RATE_LIMIT_MAX: Number.parseInt(process.env.AI_RATE_LIMIT_MAX || '20', 10) || 20,
  AI_RATE_LIMIT_WINDOW_MS: 10 * 60 * 1000,
  AI_MAX_MESSAGE_LEN: 1000,
  SQLITE_RETENTION_DAYS: Number.parseInt(process.env.SQLITE_RETENTION_DAYS || '30', 10) || 30,

  GTFS_STATIC_URL: 'https://kordis-jmk.cz/gtfs/gtfs.zip',
  GTFS_RT_URL: 'https://kordis-jmk.cz/gtfs/gtfsReal.dat',
  GTFS_RT_FALLBACK_URL: 'https://content.idsjmk.cz/kestazeni/gtfsReal.dat',

  OVERPASS_QUERY: '[out:json][timeout:45];way["railway"="tram"](49.12,16.48,49.28,16.72);out body geom;',
  TRAM_TRACKS_BRNO_FALLBACK_URL:
    'https://services6.arcgis.com/fUWVlHWZNxUvTUh8/arcgis/rest/services/Tram_trate/FeatureServer/1/query?where=1%3D1&outFields=*&f=geojson',

  GTFS_ZIP_PATH: path.join(CACHE_DIR, 'gtfs.zip'),
  GTFS_PARSED_CACHE_PATH: path.join(CACHE_DIR, 'gtfs-parsed-v6.json'),
  TRAM_TRACKS_CACHE_PATH: path.join(CACHE_DIR, 'brno-tram-tracks-osm-v2.json'),
  SQLITE_DB_PATH: path.join(CACHE_DIR, 'dpmb-stats.sqlite'),
  DPMB_ZMENY_URL: 'https://www.dpmb.cz/zmeny-v-doprave',
  DPMB_ZMENY_CACHE_PATH: path.join(CACHE_DIR, 'dpmb-zmeny-cache.html'),

  CACHE_MAX_AGE_MS: 24 * 60 * 60 * 1000,
  TRACKS_MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000,
  POLL_INTERVAL_MS: 1500
};
