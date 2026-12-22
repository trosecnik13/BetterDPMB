export const BRNO_CENTER = [16.6068, 49.1951];
export const INITIAL_ZOOM = 13.3;

export const MAX_DEAD_RECKONING_SEC = 12;
export const LERP_DURATION_MS = 400;
export const SNAP_MAX_DIST_METERS = 40;
export const SNAP_MIN_SPEED_MPS = 0.5;
export const DEG_TO_RAD = Math.PI / 180;
export const EARTH_METERS_PER_DEG_LAT = 111320;

export const TYPE_CONFIG = {
  tram: { color: '#d40000', label: 'Šalina' },
  trolleybus: { color: '#16a34a', label: 'Trolejbus' },
  bus: { color: '#2563eb', label: 'Autobus' },
  train: { color: '#f97316', label: 'Vlak' }
};

export const BASEMAPS = {
  voyager: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
  osm: {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors'
      }
    },
    layers: [{ id: 'osm-layer', type: 'raster', source: 'osm' }]
  },
  positron: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  satellite: {
    version: 8,
    sources: {
      esri: {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
        ],
        tileSize: 256,
        attribution: '© Esri, Maxar, Earthstar Geographics'
      }
    },
    layers: [{ id: 'satellite-layer', type: 'raster', source: 'esri' }]
  },
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
};

export const THEME_TRACK_COLORS = {
  dpmb: { casing: '#450a0a', rail: '#e11d48', labelBg: '#0f172a', labelText: '#f8fafc', labelHalo: '#0f172a' },
  dispatch: { casing: '#022c3d', rail: '#00f0ff', labelBg: '#040914', labelText: '#00f0ff', labelHalo: '#040914' },
  retro: { casing: '#111111', rail: '#ff3b1d', labelBg: '#fde047', labelText: '#111111', labelHalo: '#fde047' },
  emerald: { casing: '#064e3b', rail: '#059669', labelBg: '#ffffff', labelText: '#064e3b', labelHalo: '#ffffff' }
};
