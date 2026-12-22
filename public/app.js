const BRNO_CENTER = [16.6068, 49.1951];
const INITIAL_ZOOM = 13.3;

const MAX_DEAD_RECKONING_SEC = 12;
const LERP_DURATION_MS = 400;
const SNAP_MAX_DIST_METERS = 40;
const SNAP_MIN_SPEED_MPS = 0.5;
const DEG_TO_RAD = Math.PI / 180;
const EARTH_METERS_PER_DEG_LAT = 111320;

const TYPE_CONFIG = {
  tram: { color: '#d40000', label: 'Šalina' },
  trolleybus: { color: '#16a34a', label: 'Trolejbus' },
  bus: { color: '#2563eb', label: 'Autobus' },
  train: { color: '#f97316', label: 'Vlak' }
};

const BASEMAPS = {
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

// State
const vehiclesState = new Map();
const shapesMap = new Map(); // shapeId -> { feature, coords, bbox, cumDistM, totalLen }
const railSegmentsList = []; // physical smoothed OSM Brno tram tracks
const registeredIcons = new Set();

let tramTracksGeoJson = { type: 'FeatureCollection', features: [] };
let stopsGeoJson = { type: 'FeatureCollection', features: [] };

let activeFilter = 'all';
let searchQuery = '';
let activeBasemap = 'voyager';
let activeTheme = localStorage.getItem('betterdpmb_theme') || 'dpmb';
let showRails = true;
let showStops = true;
let snapEnabled = true;
let showHeatmap = false;
let showDisruptions = true;
let includePlannedDisruptions = false;
let includePastDisruptions = false;
let disruptionsData = { updatedAt: null, counts: { emergency: 0, pastEmergency: 0, planned: 0, total: 0 }, emergency: [], pastEmergency: [], planned: [], all: [] };

let selectedVehicleId = null;
let followSelected = false;
let lastServerUpdateMs = null;

let map = null;
let mapReady = false;
let currentZoomBucket = 0;

// DOM Refs
const connDot = document.getElementById('conn-dot');
const connText = document.getElementById('conn-text');
const statusVehicles = document.getElementById('status-vehicles');
const statusUpdated = document.getElementById('status-updated');
const statusFps = document.getElementById('status-fps');
const loadingToast = document.getElementById('loading-toast');
const loadingToastText = document.getElementById('loading-toast-text');

const searchInput = document.getElementById('search-input');
const clearSearchBtn = document.getElementById('clear-search-btn');
const filterButtons = document.querySelectorAll('.filter-pill');
const basemapButtons = document.querySelectorAll('.basemap-btn');
const themeButtons = document.querySelectorAll('.theme-btn');
const railsToggle = document.getElementById('rails-toggle');
const stopsToggle = document.getElementById('stops-toggle');
const snapToggle = document.getElementById('snap-toggle');
const heatmapToggle = document.getElementById('heatmap-toggle');
const disruptionsToggle = document.getElementById('disruptions-toggle');
const toggleHudBtn = document.getElementById('toggle-hud-btn');
const hudPanel = document.querySelector('.hud-panel');
const openStatsBtn = document.getElementById('open-stats-btn');
const openAnalyticsBtn = document.getElementById('open-analytics-btn');
const openDisruptionsBtn = document.getElementById('open-disruptions-btn');
const openAiBtn = document.getElementById('open-ai-btn');
const disruptionsCountBadge = document.getElementById('disruptions-count-badge');

const countEls = {
  all: document.getElementById('count-all'),
  tram: document.getElementById('count-tram'),
  trolleybus: document.getElementById('count-trolleybus'),
  bus: document.getElementById('count-bus'),
  train: document.getElementById('count-train')
};

// Detail Card Refs
const detailCard = document.getElementById('vehicle-detail');
const detailLineBadge = document.getElementById('detail-line-badge');
const detailHeadsign = document.getElementById('detail-headsign');
const closeDetailBtn = document.getElementById('close-detail-btn');
const detailEvNum = document.getElementById('detail-ev-num');
const detailCourse = document.getElementById('detail-course');
const detailDelayText = document.getElementById('detail-delay-text');
const detailStopBtn = document.getElementById('detail-stop-btn');
const detailStopName = document.getElementById('detail-stop-name');
const detailModelName = document.getElementById('detail-model-name');
const detailCapacity = document.getElementById('detail-capacity');
const detailOperator = document.getElementById('detail-operator');
const detailLowFloorIco = document.getElementById('detail-lowfloor-ico');
const detailCardPayIco = document.getElementById('detail-cardpay-ico');
const detailBikeIco = document.getElementById('detail-bike-ico');
const detailProgressBox = document.getElementById('detail-progress-box');
const detailProgressStops = document.getElementById('detail-progress-stops');
const detailZoneBadge = document.getElementById('detail-zone-badge');
const detailProgressFill = document.getElementById('detail-progress-fill');
const detailOriginName = document.getElementById('detail-origin-name');
const detailProgressPct = document.getElementById('detail-progress-pct');
const detailDestName = document.getElementById('detail-dest-name');
const detailDisruptionBanner = document.getElementById('detail-disruption-banner');
const vehiclePhotoContainer = document.getElementById('vehicle-photo-container');
const detailShortModel = document.getElementById('detail-short-model');
const detailRailLock = document.getElementById('detail-rail-lock');
const extraTelemetryPanel = document.getElementById('extra-telemetry-panel');
const detailSpeed = document.getElementById('detail-speed');
const detailBearing = document.getElementById('detail-bearing');
const detailAge = document.getElementById('detail-age');
const detailSpecs = document.getElementById('detail-specs');
const detailCoords = document.getElementById('detail-coords');
const detailSnap = document.getElementById('detail-snap');
const followVehicleBtn = document.getElementById('follow-vehicle-btn');
const btnOpenTimetable = document.getElementById('btn-open-timetable');
const btnToggleInfo = document.getElementById('btn-toggle-info');

// Side Drawer Refs
const sideDrawer = document.getElementById('side-drawer');
const drawerBadge = document.getElementById('drawer-badge');
const drawerTitle = document.getElementById('drawer-title');
const drawerSubtitle = document.getElementById('drawer-subtitle');
const closeDrawerBtn = document.getElementById('close-drawer-btn');
const tabTimetable = document.getElementById('tab-timetable');
const tabDisruptions = document.getElementById('tab-disruptions');
const tabStopStats = document.getElementById('tab-stop-stats');
const tabAnalytics = document.getElementById('tab-analytics');
const tabAi = document.getElementById('tab-ai');
const drawerTimetablePane = document.getElementById('drawer-timetable-pane');
const drawerDisruptionsPane = document.getElementById('drawer-disruptions-pane');
const drawerStatsPane = document.getElementById('drawer-stats-pane');
const drawerAnalyticsPane = document.getElementById('drawer-analytics-pane');
const drawerAiPane = document.getElementById('drawer-ai-pane');
const aiKeyWarning = document.getElementById('ai-key-warning');
const aiMessagesEl = document.getElementById('ai-messages');
const aiForm = document.getElementById('ai-form');
const aiInput = document.getElementById('ai-input');
const aiSendBtn = document.getElementById('ai-send-btn');
const aiResetBtn = document.getElementById('ai-reset-btn');
const disruptionsSummaryEl = document.getElementById('disruptions-summary');
const togglePlannedBtn = document.getElementById('toggle-planned-btn');
const togglePastBtn = document.getElementById('toggle-past-btn');
const refreshDisruptionsBtn = document.getElementById('refresh-disruptions-btn');
const disruptionsListEl = document.getElementById('disruptions-list');
const jrbrnoLink = document.getElementById('jrbrno-link');
const timetableList = document.getElementById('timetable-list');
const statsStopSearch = document.getElementById('stats-stop-search');
const selectedStopStatsEl = document.getElementById('selected-stop-stats');
const stopsStatsListEl = document.getElementById('stops-stats-list');
const refreshStatsBtn = document.getElementById('refresh-stats-btn');
const resetStopStatsBtn = document.getElementById('reset-stop-stats-btn');
const refreshAnalyticsBtn = document.getElementById('refresh-analytics-btn');
const analyticsContentEl = document.getElementById('analytics-content');

/* -------------------------------------------------------------------------- */
/*  Math & Polyline Geometry Helpers                                          */
/* -------------------------------------------------------------------------- */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

function shortestAngleDiff(fromDeg, toDeg) {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

function lerpAngle(fromDeg, toDeg, t) {
  return normalizeDeg(fromDeg + shortestAngleDiff(fromDeg, toDeg) * t);
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function formatTime(ms) {
  if (!ms) return '--:--:--';
  return new Date(ms).toLocaleTimeString('cs-CZ', { hour12: false });
}

function bearingToCompass(deg) {
  const dirs = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'];
  return dirs[Math.round(normalizeDeg(deg) / 45) % 8];
}

function formatDelayLabel(delaySec) {
  if (delaySec === null || delaySec === undefined || !Number.isFinite(delaySec)) {
    return { text: 'Bez odchylky', isLate: false, isOnTime: true };
  }
  const min = Math.round(delaySec / 60);
  if (min <= 0) {
    return { text: min === 0 ? 'Včas' : `${min} min`, isLate: false, isOnTime: true };
  }
  return { text: `+${min} min`, isLate: true, isOnTime: false };
}

function computeBBox(coords) {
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

function computeCumulativeDistances(coords) {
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

function segmentBearing(a, b) {
  const cosLat = Math.cos(((a[1] + b[1]) * 0.5) * DEG_TO_RAD);
  const dx = (b[0] - a[0]) * cosLat;
  const dy = b[1] - a[1];
  return normalizeDeg((Math.atan2(dx, dy) * 180) / Math.PI);
}

/**
 * Project [lon, lat] onto polyline, optionally restricting arc-length window [minArcM, maxArcM].
 */
function projectOntoPolyline(coords, cumDistM, lon, lat, minArcM = -Infinity, maxArcM = Infinity) {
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

function positionAtArcLength(coords, cumDistM, targetArcM, directionSign = 1) {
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

/* -------------------------------------------------------------------------- */
/*  Zero-Teleport Monotonic Stop-to-Stop Tram Rail Kinematics                 */
/* -------------------------------------------------------------------------- */

function syncTramToRoute(v) {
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

  // Project upcoming stop coordinate onto the directed route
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

  // Only jump/initialize on first load, route switch, or >1500m discontinuity; NEVER teleport mid-trip!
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

function updateTramKinematics(v, dtFrameSec, nowMs) {
  const shapeEntry = v.shapeId ? shapesMap.get(v.shapeId) : null;
  if (shapeEntry && !v.routeBound) {
    syncTramToRoute(v);
  }

  if (shapeEntry && v.routeBound && v.visualArcM !== null) {
    const deltaArcM = v.measuredArcM - v.visualArcM;
    const isStoppedStatus = v.currentStatus === 1 || v.currentStatus === 'STOPPED_AT';
    const baseCruise = v.rawSpeed > 0.8 ? v.rawSpeed : isStoppedStatus ? 0 : 5.6;

    // Smooth forward catch-up controller (strictly >= 0, never drives backwards!)
    let desiredSpeed = baseCruise;
    if (deltaArcM > 12) {
      desiredSpeed = Math.min(15.5, Math.max(baseCruise, 4.5) + deltaArcM / 15);
    } else if (deltaArcM < -12) {
      desiredSpeed = Math.max(0, baseCruise + deltaArcM / 12);
    }

    // Decelerate smoothly into the next stop platform and hold during platform dwell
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

    // Smooth acceleration/deceleration rate limit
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

  // Fallback for depot movements / missing shapes: lock onto nearest physical OSM rail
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
 * Standard @turf/turf nearestPointOnLine snapping for trolleybuses, buses, and trains.
 */
function snapRoadVehicleToShape(shapeEntry, lon, lat, fallbackBearing, vehicleState) {
  const [minLon, minLat, maxLon, maxLat] = shapeEntry.bbox;
  const pad = 0.0012;
  if (lon < minLon - pad || lon > maxLon + pad || lat < minLat - pad || lat > maxLat + pad) {
    return { snapped: false, lon, lat, bearing: fallbackBearing, dist: null };
  }

  const coords = shapeEntry.coords;
  let targetLine = shapeEntry.feature;
  let sliceStart = 0;

  if (coords.length > 30) {
    let bestIdx = 0;
    let bestSqDist = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const dx = coords[i][0] - lon;
      const dy = coords[i][1] - lat;
      const sq = dx * dx + dy * dy;
      if (sq < bestSqDist) {
        bestSqDist = sq;
        bestIdx = i;
      }
    }
    sliceStart = Math.max(0, bestIdx - 10);
    targetLine = turf.lineString(coords.slice(sliceStart, Math.min(coords.length, bestIdx + 11)));
  }

  const snapped = turf.nearestPointOnLine(targetLine, turf.point([lon, lat]), { units: 'meters' });
  const dist = snapped?.properties?.dist;

  if (!Number.isFinite(dist) || dist >= SNAP_MAX_DIST_METERS) {
    return { snapped: false, lon, lat, bearing: fallbackBearing, dist: Number.isFinite(dist) ? dist : null };
  }

  const [snappedLon, snappedLat] = snapped.geometry.coordinates;
  const globalIdx = sliceStart + (snapped.properties.index ?? 0);
  const idxA = Math.max(0, globalIdx);
  const idxB = Math.min(coords.length - 1, globalIdx + 1);
  let curveBearing = fallbackBearing;

  if (idxB > idxA) {
    curveBearing = segmentBearing(coords[idxA], coords[idxB]);
    if (vehicleState.hasBearing && Math.abs(shortestAngleDiff(curveBearing, fallbackBearing)) > 95) {
      curveBearing = normalizeDeg(curveBearing + 180);
    }
  }

  return { snapped: true, lon: snappedLon, lat: snappedLat, bearing: curveBearing, dist };
}

/* -------------------------------------------------------------------------- */
/*  Clean Map Directional Pointers & Line/Model Badges                        */
/* -------------------------------------------------------------------------- */

function createDirectionArrowSprite(vehicleType, isSelected) {
  const size = 84;
  const cx = size / 2;
  const cy = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const color = (TYPE_CONFIG[vehicleType] || TYPE_CONFIG.bus).color;

  if (isSelected) {
    ctx.beginPath();
    ctx.arc(cx, cy, 34, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(250, 204, 21, 0.32)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#facc15';
    ctx.stroke();
  }

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.55)';
  ctx.shadowBlur = 5;
  ctx.beginPath();
  ctx.moveTo(cx, 5);
  ctx.lineTo(cx + 11, 26);
  ctx.lineTo(cx, 21);
  ctx.lineTo(cx - 11, 26);
  ctx.closePath();
  ctx.fillStyle = isSelected ? '#facc15' : color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.restore();

  return ctx.getImageData(0, 0, size, size);
}

function drawOctagonPath(ctx, cx, cy, rx, ry, cut) {
  ctx.beginPath();
  ctx.moveTo(cx - rx + cut, cy - ry);
  ctx.lineTo(cx + rx - cut, cy - ry);
  ctx.lineTo(cx + rx, cy - ry + cut);
  ctx.lineTo(cx + rx, cy + ry - cut);
  ctx.lineTo(cx + rx - cut, cy + ry);
  ctx.lineTo(cx - rx + cut, cy + ry);
  ctx.lineTo(cx - rx, cy + ry - cut);
  ctx.lineTo(cx - rx, cy - ry + cut);
  ctx.closePath();
}

function ensureBadgeSprite(v, isSelected, zoomBucket) {
  const safeLine = String(v.lineName || '?').slice(0, 5);
  const showModelTag = v.vehicleType === 'tram' && zoomBucket >= 1 && v.shortModel;
  const tagKey = showModelTag ? `${v.shortModel}-${v.capacity || ''}` : '';
  const bgColor = v.routeColor || (TYPE_CONFIG[v.vehicleType] || TYPE_CONFIG.bus).color;
  const iconId = `badge-${activeTheme}-${v.vehicleType}-${safeLine}-${bgColor}-${tagKey}-${isSelected ? '1' : '0'}`;

  if (registeredIcons.has(iconId) || !mapReady) return iconId;

  const width = showModelTag ? 178 : 66;
  const height = showModelTag ? 88 : 66;
  const cx = width / 2;
  const cy = showModelTag ? 27 : 33;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (activeTheme === 'dispatch') {
    // SCADA octagonal cyber-target marker
    const rx = safeLine.length >= 3 ? 21 : 17;
    const ry = 14;
    ctx.save();
    ctx.shadowColor = isSelected ? '#facc15' : '#00f0ff';
    ctx.shadowBlur = isSelected ? 10 : 6;
    drawOctagonPath(ctx, cx, cy, rx, ry, 5);
    ctx.fillStyle = '#040914';
    ctx.fill();
    ctx.restore();

    drawOctagonPath(ctx, cx, cy, rx - 1.5, ry - 1.5, 4);
    ctx.fillStyle = bgColor;
    ctx.fill();
    drawOctagonPath(ctx, cx, cy, rx, ry, 5);
    ctx.lineWidth = isSelected ? 2.6 : 1.8;
    ctx.strokeStyle = isSelected ? '#facc15' : '#00f0ff';
    ctx.stroke();
  } else if (activeTheme === 'retro') {
    // Brutalist square/rect stamp with hard offset black shadow
    const bw = safeLine.length >= 3 ? 40 : 32;
    const bh = 28;
    ctx.fillStyle = '#111111';
    ctx.fillRect(cx - bw / 2 + 3.5, cy - bh / 2 + 3.5, bw, bh);
    ctx.fillStyle = bgColor;
    ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
    ctx.lineWidth = isSelected ? 3.5 : 2.5;
    ctx.strokeStyle = isSelected ? '#fde047' : '#111111';
    ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
  } else if (activeTheme === 'emerald') {
    // Minimalist double-ring circular halo marker
    const r = isSelected ? 19 : 16;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4.5, 0, Math.PI * 2);
    ctx.fillStyle = isSelected ? 'rgba(250, 204, 21, 0.32)' : 'rgba(16, 185, 129, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = bgColor;
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = isSelected ? '#facc15' : '#ffffff';
    ctx.stroke();
  } else {
    // Classic DPMB rounded badge
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.55)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;

    if (v.vehicleType === 'tram') {
      const bw = safeLine.length >= 3 ? 42 : 34;
      const bh = 28;
      ctx.beginPath();
      ctx.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, 7);
      ctx.fillStyle = bgColor;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, 7);
      ctx.lineWidth = isSelected ? 3.2 : 2.2;
      ctx.strokeStyle = isSelected ? '#facc15' : '#ffffff';
      ctx.stroke();
    } else {
      const r = isSelected ? 19 : 16;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = bgColor;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = isSelected ? 3 : 2;
      ctx.strokeStyle = isSelected ? '#facc15' : '#ffffff';
      ctx.stroke();
    }
  }

  let fontSize = 17;
  if (safeLine.length === 3) fontSize = 13.5;
  else if (safeLine.length >= 4) fontSize = 11;

  ctx.font = `800 ${fontSize}px ${activeTheme === 'dispatch' ? '"JetBrains Mono", monospace' : '"Plus Jakarta Sans", Inter, sans-serif'}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(safeLine, cx, cy + 0.5);

  if (showModelTag) {
    const capStr = v.capacity ? ` • ${v.capacity} os.` : '';
    const labelText = `${v.shortModel} • ${v.label}${capStr}`;
    ctx.font = '700 11.5px "JetBrains Mono", monospace';
    const textW = ctx.measureText(labelText).width;
    const pillW = Math.min(width - 6, textW + 14);
    const pillY = 49;

    if (activeTheme === 'retro') {
      ctx.fillStyle = '#111111';
      ctx.fillRect(cx - pillW / 2 + 2.5, pillY + 2.5, pillW, 22);
      ctx.fillStyle = '#fde047';
      ctx.fillRect(cx - pillW / 2, pillY, pillW, 22);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#111111';
      ctx.strokeRect(cx - pillW / 2, pillY, pillW, 22);
      ctx.fillStyle = '#111111';
      ctx.fillText(labelText, cx, pillY + 11.5);
    } else if (activeTheme === 'emerald') {
      ctx.beginPath();
      ctx.roundRect(cx - pillW / 2, pillY, pillW, 22, 11);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(5, 150, 105, 0.45)';
      ctx.stroke();
      ctx.fillStyle = '#064e3b';
      ctx.fillText(labelText, cx, pillY + 11.5);
    } else if (activeTheme === 'dispatch') {
      ctx.fillStyle = '#040914';
      ctx.fillRect(cx - pillW / 2, pillY, pillW, 22);
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = '#00f0ff';
      ctx.strokeRect(cx - pillW / 2, pillY, pillW, 22);
      ctx.fillStyle = '#00f0ff';
      ctx.fillText(labelText, cx, pillY + 11.5);
    } else {
      ctx.beginPath();
      ctx.roundRect(cx - pillW / 2, pillY, pillW, 22, 6);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(labelText, cx, pillY + 11.5);
    }
  }

  const imgData = ctx.getImageData(0, 0, width, height);
  if (!map.hasImage(iconId)) {
    map.addImage(iconId, imgData, { pixelRatio: 2 });
  }
  registeredIcons.add(iconId);
  return iconId;
}

/* -------------------------------------------------------------------------- */
/*  Vehicle Snapshot Ingestion & Official DPMB Photos                         */
/* -------------------------------------------------------------------------- */

function handleVehicleSnapshot(payload) {
  if (!payload || !Array.isArray(payload.vehicles)) return;

  const now = performance.now();
  lastServerUpdateMs = payload.timestamp || Date.now();
  statusUpdated.textContent = formatTime(lastServerUpdateMs);

  const seenIds = new Set();
  const seenPhysicalKeys = new Set();

  for (const raw of payload.vehicles) {
    const physKey = raw.label ? `${raw.vehicleType}:${raw.label}` : raw.id;
    if (seenPhysicalKeys.has(physKey)) continue;
    seenPhysicalKeys.add(physKey);

    seenIds.add(raw.id);
    const existing = vehiclesState.get(raw.id);

    if (!existing) {
      const initBearing = raw.bearing !== null ? normalizeDeg(raw.bearing) : 0;
      const initSpeed = raw.speed !== null ? Math.max(0, raw.speed) : 0;

      const vObj = {
        ...raw,
        rawLat: raw.latitude,
        rawLon: raw.longitude,
        rawSpeed: initSpeed,
        rawBearing: initBearing,
        hasBearing: raw.bearing !== null,
        packetTimestamp: raw.timestamp,
        motionOriginTime: now,

        // Road lerp state
        renderLon: raw.longitude,
        renderLat: raw.latitude,
        renderBearing: initBearing,
        lerpFromLon: raw.longitude,
        lerpFromLat: raw.latitude,
        lerpFromBearing: initBearing,
        lerpStartTime: now - LERP_DURATION_MS,

        // Stateful 1D route kinematics for trams
        activeShapeId: null,
        routeBound: false,
        visualArcM: null,
        measuredArcM: null,
        nextStopArcM: null,
        currentSpeedMps: initSpeed,
        dwellUntilMs: 0,
        lastDwelledStopId: null,

        lastSnapDist: null,
        isSnapped: false
      };

      if (vObj.vehicleType === 'tram') {
        syncTramToRoute(vObj);
      }
      vehiclesState.set(raw.id, vObj);
    } else {
      const moved =
        Math.abs(raw.latitude - existing.rawLat) > 1e-6 ||
        Math.abs(raw.longitude - existing.rawLon) > 1e-6;
      const newerTimestamp = raw.timestamp !== existing.packetTimestamp;

      existing.label = raw.label || existing.label;
      existing.displayLabel = raw.displayLabel || existing.displayLabel;
      existing.courseCode = raw.courseCode || existing.courseCode;
      existing.model = raw.model || existing.model;
      existing.shortModel = raw.shortModel || existing.shortModel;
      existing.modelKey = raw.modelKey || existing.modelKey;
      existing.images = Array.isArray(raw.images) ? raw.images : existing.images;
      existing.lowFloor = raw.lowFloor ?? existing.lowFloor;
      existing.cardPay = raw.cardPay ?? existing.cardPay;
      existing.operator = raw.operator || existing.operator;
      existing.lengthM = raw.lengthM || existing.lengthM;
      existing.capacity = raw.capacity || existing.capacity;
      existing.capacityDetail = raw.capacityDetail || existing.capacityDetail;
      existing.currentStatus = raw.currentStatus ?? existing.currentStatus;
      existing.lineName = raw.lineName || existing.lineName;
      existing.headsign = raw.headsign || existing.headsign;
      existing.shapeId = raw.shapeId || existing.shapeId;
      existing.tripId = raw.tripId || existing.tripId;
      existing.vehicleType = raw.vehicleType || existing.vehicleType;
      existing.routeColor = raw.routeColor ?? existing.routeColor;

      if (raw.currentStopId && raw.currentStopId !== existing.currentStopId) {
        existing.dwellUntilMs = 0; // released to drive toward next stop!
      }
      existing.currentStopId = raw.currentStopId || existing.currentStopId;
      existing.currentStopBaseId = raw.currentStopBaseId || existing.currentStopBaseId;
      existing.currentStopName = raw.currentStopName || existing.currentStopName;
      existing.originStopName = raw.originStopName || existing.originStopName;
      existing.currentStopIdx = raw.currentStopIdx ?? existing.currentStopIdx;
      existing.totalStops = raw.totalStops ?? existing.totalStops;
      existing.tripProgressPct = raw.tripProgressPct ?? existing.tripProgressPct;
      existing.stopZone = raw.stopZone || existing.stopZone;
      existing.bikesAllowed = raw.bikesAllowed ?? existing.bikesAllowed;
      existing.nextStopLon = raw.nextStopLon ?? existing.nextStopLon;
      existing.nextStopLat = raw.nextStopLat ?? existing.nextStopLat;
      existing.delay = raw.delay ?? existing.delay;

      if (moved || newerTimestamp) {
        let nextSpeed = raw.speed !== null ? Math.max(0, raw.speed) : existing.rawSpeed;
        let nextBearing = raw.bearing !== null ? normalizeDeg(raw.bearing) : existing.rawBearing;
        let hasBearing = raw.bearing !== null || existing.hasBearing;

        if (moved) {
          const dtSec = Math.max(1, (now - existing.motionOriginTime) / 1000);
          const distM = turf.distance(
            [existing.rawLon, existing.rawLat],
            [raw.longitude, raw.latitude],
            { units: 'meters' }
          );
          if ((raw.speed === null || raw.speed === 0) && distM > 2) {
            nextSpeed = Math.min(distM / dtSec, 22);
          }
          if (raw.bearing === null && distM > 2) {
            nextBearing = normalizeDeg(
              turf.bearing([existing.rawLon, existing.rawLat], [raw.longitude, raw.latitude])
            );
            hasBearing = true;
          }
        }

        if (existing.vehicleType !== 'tram') {
          existing.lerpFromLon = existing.renderLon;
          existing.lerpFromLat = existing.renderLat;
          existing.lerpFromBearing = existing.renderBearing;
          existing.lerpStartTime = now;
        }

        existing.rawLat = raw.latitude;
        existing.rawLon = raw.longitude;
        existing.rawSpeed = nextSpeed;
        existing.rawBearing = nextBearing;
        existing.hasBearing = hasBearing;
        existing.packetTimestamp = raw.timestamp;
        existing.motionOriginTime = now;

        if (existing.vehicleType === 'tram') {
          syncTramToRoute(existing);
        }
      }
    }
  }

  for (const id of vehiclesState.keys()) {
    if (!seenIds.has(id)) {
      vehiclesState.delete(id);
      if (selectedVehicleId === id) clearSelection();
    }
  }

  updateFilterCounts();
  updateHeatmapSource();
  if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
    updateSelectedRouteLayer(vehiclesState.get(selectedVehicleId));
  }
}

function matchesFilter(v) {
  if (activeFilter !== 'all' && v.vehicleType !== activeFilter) return false;
  if (searchQuery) {
    const q = searchQuery;
    const hit =
      String(v.lineName).toLowerCase().includes(q) ||
      String(v.label).toLowerCase().includes(q) ||
      String(v.displayLabel).toLowerCase().includes(q) ||
      String(v.model).toLowerCase().includes(q) ||
      String(v.headsign).toLowerCase().includes(q);
    if (!hit) return false;
  }
  return true;
}

function updateFilterCounts() {
  const counts = { all: 0, tram: 0, trolleybus: 0, bus: 0, train: 0 };
  for (const v of vehiclesState.values()) {
    counts.all++;
    if (counts[v.vehicleType] !== undefined) counts[v.vehicleType]++;
  }
  for (const [key, el] of Object.entries(countEls)) {
    if (el) el.textContent = String(counts[key]);
  }
}

function updateHeatmapSource() {
  if (!mapReady || !showHeatmap) return;
  const hs = map.getSource('delay-heatmap-source');
  if (!hs) return;
  const features = [];
  for (const v of vehiclesState.values()) {
    if (v.delay && v.delay > 60) {
      features.push({
        type: 'Feature',
        properties: { weight: clamp(v.delay / 360, 0.1, 1.5) },
        geometry: { type: 'Point', coordinates: [v.renderLon, v.renderLat] }
      });
    }
  }
  hs.setData({ type: 'FeatureCollection', features });
}

/* -------------------------------------------------------------------------- */
/*  Vehicle Detail Card (Official DPMB Photos), Timetable, Stats & Analytics  */
/* -------------------------------------------------------------------------- */

function updateSelectedRouteLayer(vehicle) {
  if (!mapReady) return;
  const source = map.getSource('selected-route-source');
  if (!source) return;

  const shapeEntry = vehicle?.shapeId ? shapesMap.get(vehicle.shapeId) : null;
  if (!shapeEntry) {
    source.setData({ type: 'FeatureCollection', features: [] });
    return;
  }

  const color = vehicle.routeColor || (TYPE_CONFIG[vehicle.vehicleType] || TYPE_CONFIG.bus).color;
  if (map.getLayer('selected-route-line')) map.setPaintProperty('selected-route-line', 'line-color', color);
  if (map.getLayer('selected-route-glow')) map.setPaintProperty('selected-route-glow', 'line-color', color);

  source.setData({ type: 'FeatureCollection', features: [shapeEntry.feature] });
}

function renderFleetPhotos(v) {
  const imgs = Array.isArray(v.images) ? v.images : [];
  if (imgs.length === 0) {
    return `<div style="font-size:12px;color:#64748b;font-weight:600;">🚆 ${v.model}</div>`;
  }

  const numParts = String(v.displayLabel || v.label || '')
    .split('+')
    .map((s) => s.trim());

  if (imgs.length >= 2) {
    return `
      <div class="fleet-photo-row coupled">
        <div class="fleet-photo-card">
          <img src="${imgs[0]}" alt="${v.model}" loading="lazy" />
          <span class="fleet-photo-num">${numParts[0] || v.label}</span>
        </div>
        <span class="fleet-plus">+</span>
        <div class="fleet-photo-card">
          <img src="${imgs[1]}" alt="${v.model}" loading="lazy" />
          <span class="fleet-photo-num">${numParts[1] || '2. vůz'}</span>
        </div>
      </div>`;
  }

  return `
    <div class="fleet-photo-row">
      <div class="fleet-photo-card">
        <img src="${imgs[0]}" alt="${v.model}" loading="lazy" />
        <span class="fleet-photo-num">${v.displayLabel || v.label}</span>
      </div>
    </div>`;
}

let lastPhotoKey = '';
function selectVehicle(vehicleId) {
  const v = vehiclesState.get(vehicleId);
  if (!v) return;
  selectedVehicleId = vehicleId;
  lastPhotoKey = '';
  updateSelectedRouteLayer(v);
  detailCard.classList.remove('hidden');
  renderDetailCard(v);
}

function clearSelection() {
  selectedVehicleId = null;
  followSelected = false;
  followVehicleBtn.classList.remove('active');
  followVehicleBtn.textContent = '📍 Sledovat vůz kamerou';
  detailCard.classList.add('hidden');
  if (mapReady && map.getSource('selected-route-source')) {
    map.getSource('selected-route-source').setData({ type: 'FeatureCollection', features: [] });
  }
}

function renderDetailCard(v) {
  const cfg = TYPE_CONFIG[v.vehicleType] || TYPE_CONFIG.bus;
  const badgeBg = v.routeColor || cfg.color;

  detailLineBadge.textContent = v.lineName || '?';
  detailLineBadge.style.background = badgeBg;
  detailHeadsign.textContent = v.headsign || `Linka ${v.lineName}`;
  detailHeadsign.title = v.headsign || '';

  detailEvNum.textContent = v.displayLabel || v.label || v.id;
  detailCourse.textContent = v.courseCode || '—';

  const delayInfo = formatDelayLabel(v.delay);
  detailDelayText.textContent = delayInfo.text;
  const delayChip = detailDelayText.closest('.delay-chip');
  if (delayChip) delayChip.classList.toggle('ontime', delayInfo.isOnTime);

  detailStopName.textContent = v.currentStopName || 'Na trase (Brno)';
  detailModelName.textContent = v.model || cfg.label;
  detailCapacity.textContent = v.capacityDetail || `${v.capacity || 110} osob`;
  detailOperator.textContent = v.operator || 'DPMB';
  detailLowFloorIco.style.opacity = v.lowFloor ? '1' : '0.28';
  detailCardPayIco.style.opacity = v.cardPay ? '1' : '0.28';
  detailBikeIco.style.opacity = v.bikesAllowed ? '1' : '0.25';

  if (v.tripProgressPct !== null && v.tripProgressPct !== undefined && v.totalStops > 1) {
    detailProgressBox.classList.remove('hidden');
    const stepHuman = v.currentStopIdx !== null && v.currentStopIdx !== undefined ? v.currentStopIdx + 1 : 1;
    detailProgressStops.textContent = `Zastávka ${stepHuman} / ${v.totalStops}`;
    detailProgressFill.style.width = `${clamp(v.tripProgressPct, 0, 100)}%`;
    detailProgressPct.textContent = `${v.tripProgressPct} %`;
    detailOriginName.textContent = v.originStopName || 'Start';
    detailDestName.textContent = v.headsign || 'Cíl';

    if (v.stopZone) {
      detailZoneBadge.textContent = `Pásmo ${v.stopZone}`;
      detailZoneBadge.classList.remove('hidden');
    } else {
      detailZoneBadge.classList.add('hidden');
    }
  } else {
    detailProgressBox.classList.add('hidden');
  }

  // Highlight active DPMB emergency/closure for this line if any
  const lineStr = String(v.lineName || '').trim();
  const matchingAlert =
    (disruptionsData.emergency || []).find((d) => d.isActive !== false && Array.isArray(d.lines) && d.lines.includes(lineStr)) ||
    (includePlannedDisruptions
      ? (disruptionsData.planned || []).find((d) => d.isActive && Array.isArray(d.lines) && d.lines.includes(lineStr))
      : null);
  if (matchingAlert) {
    detailDisruptionBanner.textContent = `⚠️ ${matchingAlert.categoryLabel}: ${matchingAlert.title} →`;
    detailDisruptionBanner.dataset.did = matchingAlert.id;
    detailDisruptionBanner.classList.remove('hidden');
  } else {
    detailDisruptionBanner.classList.add('hidden');
  }

  detailShortModel.textContent = v.shortModel || cfg.label;
  if (v.vehicleType === 'tram') {
    detailRailLock.textContent = v.dwellUntilMs && performance.now() < v.dwellUntilMs ? '🛑 Stanicuje v zastávce' : '🔒 Pouze na kolejích';
    detailRailLock.classList.remove('hidden');
  } else {
    detailRailLock.classList.add('hidden');
  }

  const photoKey = `${(v.images || []).join(',')}-${v.displayLabel}`;
  if (photoKey !== lastPhotoKey) {
    lastPhotoKey = photoKey;
    vehiclePhotoContainer.innerHTML = renderFleetPhotos(v);
  }

  const liveSpeedKmh =
    v.vehicleType === 'tram' && v.currentSpeedMps !== undefined
      ? (v.currentSpeedMps * 3.6).toFixed(1)
      : (v.rawSpeed * 3.6).toFixed(1);
  detailSpeed.textContent = `${liveSpeedKmh} km/h`;
  const roundedBearing = Math.round(v.renderBearing);
  detailBearing.textContent = `${roundedBearing}° (${bearingToCompass(roundedBearing)})`;
  detailAge.textContent = `${Math.max(0, Math.round(Date.now() / 1000 - v.packetTimestamp))} s`;
  detailSpecs.textContent = `${v.lengthM || 15} m / ${v.capacityDetail || `${v.capacity || 110} osob`}`;
  detailCoords.textContent = `${v.renderLat.toFixed(5)}, ${v.renderLon.toFixed(5)}`;

  if (v.vehicleType === 'tram') {
    detailSnap.textContent =
      v.lastSnapDist !== null
        ? `Plynule po trase na kolejích (odchylka GPS ${v.lastSnapDist.toFixed(1)} m)`
        : 'Zamčeno na kolejích';
    detailSnap.style.color = '#15803d';
  } else if (v.isSnapped && v.lastSnapDist !== null) {
    detailSnap.textContent = `Přichyceno na trasu (${v.lastSnapDist.toFixed(1)} m)`;
    detailSnap.style.color = '#15803d';
  } else {
    detailSnap.textContent = v.rawSpeed <= SNAP_MIN_SPEED_MPS ? 'Vůz stojí' : 'Volná GPS projekce';
    detailSnap.style.color = '#475569';
  }
}

function switchDrawerTab(tab) {
  tabTimetable.classList.toggle('active', tab === 'timetable');
  tabDisruptions.classList.toggle('active', tab === 'disruptions');
  tabStopStats.classList.toggle('active', tab === 'stats');
  tabAnalytics.classList.toggle('active', tab === 'analytics');
  tabAi.classList.toggle('active', tab === 'ai');
  drawerTimetablePane.classList.toggle('hidden', tab !== 'timetable');
  drawerDisruptionsPane.classList.toggle('hidden', tab !== 'disruptions');
  drawerStatsPane.classList.toggle('hidden', tab !== 'stats');
  drawerAnalyticsPane.classList.toggle('hidden', tab !== 'analytics');
  drawerAiPane.classList.toggle('hidden', tab !== 'ai');
}

function getVisibleDisruptions() {
  const list = [...(disruptionsData.emergency || [])];
  if (includePlannedDisruptions) list.push(...(disruptionsData.planned || []));
  if (includePastDisruptions) list.push(...(disruptionsData.pastEmergency || []));
  return list;
}

function updateDisruptionsMapSource() {
  if (!mapReady) return;
  const src = map.getSource('disruptions-source');
  if (!src) return;
  // Map markers show ONLY currently active emergencies (+ planned if toggled on), never past ended events
  const list = [...(disruptionsData.emergency || [])];
  if (includePlannedDisruptions) list.push(...(disruptionsData.planned || []));
  const features = list
    .filter((d) => Number.isFinite(d.lon) && Number.isFinite(d.lat))
    .map((d) => ({
      type: 'Feature',
      id: d.id,
      properties: {
        id: d.id,
        title: d.title,
        category: d.category,
        icon: d.category === 'emergency' ? 'disruption-emergency' : 'disruption-planned'
      },
      geometry: {
        type: 'Point',
        coordinates: [d.lon, d.lat]
      }
    }));
  src.setData({ type: 'FeatureCollection', features });
}

function renderDisruptionsList(highlightId = null) {
  const emgCount = (disruptionsData.emergency || []).length;
  const pastCount = (disruptionsData.pastEmergency || []).length;
  const plnCount = (disruptionsData.planned || []).length;

  disruptionsCountBadge.textContent = String(includePlannedDisruptions ? emgCount + plnCount : emgCount);
  disruptionsSummaryEl.textContent =
    emgCount === 0
      ? `Aktuálně 0 probíhajících mimořádných událostí • ${plnCount} plánovaných, ${pastCount} ukončených`
      : `Probíhá ${emgCount} mimořádných událostí • ${plnCount} plánovaných, ${pastCount} ukončených`;

  togglePlannedBtn.classList.toggle('active', includePlannedDisruptions);
  togglePlannedBtn.textContent = includePlannedDisruptions
    ? `📅 Skrýt plánované (${plnCount})`
    : `📅 + Plánované výluky (${plnCount})`;

  togglePastBtn.classList.toggle('active', includePastDisruptions);
  togglePastBtn.textContent = includePastDisruptions
    ? `📜 Skrýt archiv (${pastCount})`
    : `📜 Archiv ukončených (${pastCount})`;

  const items = getVisibleDisruptions();
  if (items.length === 0) {
    disruptionsListEl.innerHTML = `<p class="empty-hint">Momentálně neprobíhá žádná mimořádná událost. Můžete si zobrazit plánované výluky nebo archiv ukončených událostí výše.</p>`;
    return;
  }

  disruptionsListEl.innerHTML = items
    .map((d) => {
      const isHighlight = highlightId && highlightId === d.id;
      const isPast = d.category === 'past_emergency' || d.isPast;
      const cardCls = isPast ? 'past' : d.category === 'planned' ? 'planned' : '';
      const badgeTxt = isPast
        ? '✅ Již proběhlo (ukončeno)'
        : d.category === 'emergency'
          ? '🚨 Mimořádná událost (probíhá)'
          : d.isActive
            ? '🚧 Plánovaná výluka (probíhá)'
            : '📅 Plánovaná výluka';
      const linesHtml =
        d.lines && d.lines.length > 0
          ? `<div class="disruption-lines">
              <span style="font-size:10.5px;font-weight:700;color:#64748b;">Linky:</span>
              ${d.lines
                .map((ln) => `<button class="disruption-line-btn" data-line="${ln}" title="Filtrovat mapu na linku ${ln}">${ln}</button>`)
                .join('')}
            </div>`
          : '';
      const timeRange = d.fromText ? `${d.fromText}${d.toText ? ` → ${d.toText}` : ''}` : '';
      return `
        <article class="disruption-card ${cardCls}" id="card-${d.id}" style="${isHighlight ? 'box-shadow:0 0 0 2px #0284c7;' : ''}">
          <div class="disruption-card-head">
            <span class="disruption-tag">${badgeTxt}</span>
            <span class="disruption-time">${timeRange}</span>
          </div>
          <div class="disruption-title">${d.title}</div>
          ${linesHtml}
          ${d.description ? `<div class="disruption-desc">${d.description}</div>` : ''}
          <div class="disruption-actions">
            <button class="disruption-loc-btn" data-lon="${d.lon}" data-lat="${d.lat}" data-stop-id="${d.stopId || ''}">
              📍 ${d.locationName || 'Ukázat na mapě'}
            </button>
            <a class="disruption-ext-link" href="${d.url}" target="_blank" rel="noopener noreferrer">Detail dpmb.cz ↗</a>
          </div>
        </article>`;
    })
    .join('');

  disruptionsListEl.querySelectorAll('.disruption-loc-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lon = Number.parseFloat(btn.dataset.lon);
      const lat = Number.parseFloat(btn.dataset.lat);
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15.2), duration: 550 });
      }
    });
  });

  disruptionsListEl.querySelectorAll('.disruption-line-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ln = btn.dataset.line || '';
      searchInput.value = ln;
      searchQuery = ln.toLowerCase();
      clearSearchBtn.classList.toggle('hidden', searchQuery.length === 0);
      activeFilter = 'all';
      filterButtons.forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
    });
  });

  if (highlightId) {
    const el = document.getElementById(`card-${highlightId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

async function loadDisruptions() {
  try {
    const res = await fetch('/api/disruptions', { cache: 'no-store' });
    if (!res.ok) return;
    disruptionsData = await res.json();
    updateDisruptionsMapSource();
    renderDisruptionsList();
    if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
      renderDetailCard(vehiclesState.get(selectedVehicleId));
    }
  } catch {}
}

function openDisruptionsDrawer(highlightId = null) {
  sideDrawer.classList.remove('hidden');
  switchDrawerTab('disruptions');
  drawerBadge.textContent = '⚠️';
  drawerBadge.style.background = '#d97706';
  drawerTitle.textContent = 'Výluky & Mimořádné události';
  drawerSubtitle.textContent = 'Oficiální data dpmb.cz/zmeny-v-doprave';
  renderDisruptionsList(highlightId);
}

async function openTimetableForVehicle(v) {
  if (!v) return;
  sideDrawer.classList.remove('hidden');
  switchDrawerTab('timetable');

  const color = v.routeColor || (TYPE_CONFIG[v.vehicleType] || TYPE_CONFIG.bus).color;
  drawerBadge.textContent = v.lineName || '?';
  drawerBadge.style.background = color;
  drawerTitle.textContent = 'Jízdní řád spoje';
  drawerSubtitle.textContent = `Linka ${v.lineName} → ${v.headsign || 'Brno'}`;

  const fallbackJrUrl =
    v.lineName && v.lineName !== '?' ? `https://jrbrno.cz/L${encodeURIComponent(v.lineName)}` : 'https://jrbrno.cz/';
  jrbrnoLink.href = fallbackJrUrl;

  if (!v.tripId) {
    timetableList.innerHTML = `<p class="empty-hint">Vůz nemá v GTFS-RT přiřazené ID spoje. Oficiální jízdní řád linky najdete na jrbrno.cz.</p>`;
    return;
  }

  timetableList.innerHTML = `<p class="empty-hint">Načítám jízdní řád spoje ${v.tripId}…</p>`;

  try {
    const res = await fetch(`/api/trips/${encodeURIComponent(v.tripId)}/timetable`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    jrbrnoLink.href = data.jrbrnoUrl || fallbackJrUrl;

    if (!Array.isArray(data.stops) || data.stops.length === 0) {
      timetableList.innerHTML = `<p class="empty-hint">Pro tento spoj nebyly nalezeny žádné zastávky.</p>`;
      return;
    }

    const delayMin = data.delaySec !== null && data.delaySec !== undefined ? Math.round(data.delaySec / 60) : null;
    timetableList.innerHTML = data.stops
      .map((s) => {
        const estHtml =
          s.estimatedTime && delayMin !== null && delayMin > 0
            ? `<span class="tt-est">${s.estimatedTime} (+${delayMin}m)</span>`
            : '';
        return `
          <div class="tt-row ${s.isCurrent ? 'current' : ''}" data-stop-id="${s.baseId}" data-lon="${s.lon}" data-lat="${s.lat}">
            <span class="tt-time">${s.scheduledTime}</span>
            <span class="tt-dot"></span>
            <span class="tt-name">${s.stopName}</span>
            ${estHtml}
            <span class="tt-zone">Z${s.zone || '100'}</span>
          </div>`;
      })
      .join('');

    timetableList.querySelectorAll('.tt-row').forEach((row) => {
      row.addEventListener('click', () => {
        const stopId = row.dataset.stopId;
        const lon = Number.parseFloat(row.dataset.lon);
        const lat = Number.parseFloat(row.dataset.lat);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15), duration: 500 });
        }
        if (stopId) openStopStatsDrawer(stopId);
      });
    });
  } catch (err) {
    timetableList.innerHTML = `<p class="empty-hint">Jízdní řád se nepodařilo načíst (${err.message}).</p>`;
  }
}

async function openStopStatsDrawer(stopId = null) {
  sideDrawer.classList.remove('hidden');
  switchDrawerTab('stats');

  drawerBadge.textContent = '📊';
  drawerBadge.style.background = '#0ea5e9';
  drawerTitle.textContent = 'Statistiky & Odjezdy zastávek';
  drawerSubtitle.textContent = 'Průměrná zpoždění (SQLite) & živá tabule ELP';

  await loadAllStopsStats();
  if (stopId) await loadSingleStopStats(stopId);
}

async function loadAllStopsStats() {
  const q = statsStopSearch.value.trim();
  try {
    const res = await fetch(`/api/stats/stops?mode=tram&q=${encodeURIComponent(q)}`);
    const data = await res.json();

    if (!data.stops || data.stops.length === 0) {
      stopsStatsListEl.innerHTML = `<p class="empty-hint">Databáze právě sbírá první odjezdy šalin ze zastávek v reálném čase.</p>`;
      return;
    }

    stopsStatsListEl.innerHTML = data.stops
      .map((s) => {
        const avgMin = (s.overallAvgDelaySec / 60).toFixed(1);
        const pillCls = s.overallAvgDelaySec <= 60 ? 'good' : s.overallAvgDelaySec <= 180 ? 'warn' : '';
        const sign = s.overallAvgDelaySec > 0 ? '+' : '';
        const lineTags = s.lines.map((l) => `L${l.lineName}`).join(', ');
        return `
          <div class="stop-list-item" data-stop-id="${s.stopId}" data-lon="${s.lon}" data-lat="${s.lat}">
            <div>
              <div style="font-weight:700;font-size:13px;color:#0f172a;">${s.stopName}</div>
              <div style="font-size:11px;color:#64748b;">${lineTags} • ${s.totalSamples} odjezdů</div>
            </div>
            <span class="avg-pill ${pillCls}">${sign}${avgMin} min</span>
          </div>`;
      })
      .join('');

    stopsStatsListEl.querySelectorAll('.stop-list-item').forEach((item) => {
      item.addEventListener('click', () => {
        const sid = item.dataset.stopId;
        const lon = Number.parseFloat(item.dataset.lon);
        const lat = Number.parseFloat(item.dataset.lat);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15), duration: 500 });
        }
        loadSingleStopStats(sid);
      });
    });
  } catch (err) {
    stopsStatsListEl.innerHTML = `<p class="empty-hint">Chyba načítání statistik: ${err.message}</p>`;
  }
}

async function loadSingleStopStats(stopId) {
  selectedStopStatsEl.classList.remove('hidden');
  selectedStopStatsEl.innerHTML = `<p class="empty-hint">Načítám statistiky a odjezdy…</p>`;

  try {
    const res = await fetch(`/api/stats/stops/${encodeURIComponent(stopId)}`);
    const data = await res.json();

    const overallMin = (data.overallAvgDelaySec / 60).toFixed(1);
    const pillCls = data.overallAvgDelaySec <= 60 ? 'good' : data.overallAvgDelaySec <= 180 ? 'warn' : '';
    const sign = data.overallAvgDelaySec > 0 ? '+' : '';
    const maxAvg = Math.max(60, ...(data.lines || []).map((l) => Math.abs(l.avgDelaySec)));

    const elpHtml =
      data.approachingVehicles && data.approachingVehicles.length > 0
        ? `<div class="elp-board">
            <div class="elp-title">🖥️ Nejbližší odjezdy ze zastávky (ELP)</div>
            ${data.approachingVehicles
              .slice(0, 6)
              .map(
                (av) => `
              <div class="elp-row" data-vid="${av.vehicleId}">
                <span class="line-mini-badge" style="background:${av.routeColor || (TYPE_CONFIG[av.vehicleType] || TYPE_CONFIG.tram).color}">${av.lineName}</span>
                <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;">${av.headsign || ''}</span>
                <span style="font-size:10.5px;color:#94a3b8;">${av.shortModel || ''}</span>
                <span class="elp-eta">${av.etaMin === 0 ? '< 1 min' : `${av.etaMin} min`}</span>
              </div>`
              )
              .join('')}
          </div>`
        : '';

    const linesHtml =
      data.lines && data.lines.length > 0
        ? `<div style="font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;">Průměrné zpoždění podle linek:</div>
          ${data.lines
            .map((l) => {
              const pct = Math.min(100, Math.max(6, Math.round((Math.max(0, l.avgDelaySec) / maxAvg) * 100)));
              const lMin = (l.avgDelaySec / 60).toFixed(1);
              const lSign = l.avgDelaySec > 0 ? '+' : '';
              return `
                <div class="line-stat-row">
                  <div class="line-stat-top">
                    <div style="display:flex;align-items:center;gap:7px;">
                      <span class="line-mini-badge">${l.lineName}</span>
                      <strong>Linka ${l.lineName}</strong>
                      <span style="font-size:11px;color:#64748b;">(${l.sampleCount}×)</span>
                    </div>
                    <strong class="mono">${lSign}${lMin} min <span style="font-weight:500;color:#64748b;">(${l.avgDelaySec}s)</span></strong>
                  </div>
                  <div class="delay-bar-track"><div class="delay-bar-fill" style="width:${pct}%"></div></div>
                </div>`;
            })
            .join('')}`
        : `<p class="empty-hint">Zatím 0 zaznamenaných odjezdů v databázi.</p>`;

    const transfersHtml =
      data.transfers && data.transfers.length > 0
        ? `<div class="transfers-box">
            <div style="font-size:10.5px;font-weight:700;color:#475569;text-transform:uppercase;">🔄 Přestupní vazby (GTFS transfers):</div>
            <div class="transfer-chips">
              ${data.transfers
                .slice(0, 6)
                .map(
                  (tr) =>
                    `<button class="transfer-chip" data-tid="${tr.toBaseId}" title="Min. čas přestupu: ${Math.round(tr.minTimeSec / 60)} min">↗ ${tr.toName} (${Math.round(tr.minTimeSec / 60)}m)</button>`
                )
                .join('')}
            </div>
          </div>`
        : '';

    selectedStopStatsEl.innerHTML = `
      <div class="stop-stat-head">
        <div>
          <h3>📍 ${data.stopName || stopId}</h3>
          <span class="stop-stat-sub">Pásmo ${data.zone || '100'} • ${data.totalSamples} odjezdů v SQLite DB</span>
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <span class="avg-pill ${pillCls}">Ø ${sign}${overallMin} min</span>
          <button id="reset-single-stop-btn" class="mini-refresh-btn danger-btn" title="Promazat odjezdy této zastávky">🗑️</button>
        </div>
      </div>
      ${elpHtml}
      ${transfersHtml}
      ${linesHtml}`;

    const resetSingleBtn = document.getElementById('reset-single-stop-btn');
    if (resetSingleBtn) {
      resetSingleBtn.addEventListener('click', async () => {
        resetSingleBtn.disabled = true;
        try {
          await fetch(`/api/stats/stops/${encodeURIComponent(stopId)}`, { method: 'DELETE' });
          await Promise.all([loadSingleStopStats(stopId), loadAllStopsStats(), loadStops()]);
          if (!drawerAnalyticsPane.classList.contains('hidden')) loadAnalytics();
        } catch {}
      });
    }

    selectedStopStatsEl.querySelectorAll('.transfer-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const tid = chip.dataset.tid;
        if (tid) loadSingleStopStats(tid);
      });
    });

    selectedStopStatsEl.querySelectorAll('.elp-row').forEach((row) => {
      row.addEventListener('click', () => {
        const vid = row.dataset.vid;
        const veh = vehiclesState.get(vid);
        if (veh) {
          selectVehicle(vid);
          map.easeTo({ center: [veh.renderLon, veh.renderLat], zoom: Math.max(map.getZoom(), 14.5), duration: 450 });
        }
      });
    });
  } catch (err) {
    selectedStopStatsEl.innerHTML = `<p class="empty-hint">Chyba: ${err.message}</p>`;
  }
}

async function openAnalyticsDrawer() {
  sideDrawer.classList.remove('hidden');
  switchDrawerTab('analytics');

  drawerBadge.textContent = '📈';
  drawerBadge.style.background = '#ec4899';
  drawerTitle.textContent = 'Analytika & Grafy provozu';
  drawerSubtitle.textContent = 'Živá data KORDIS + historie SQLite';

  await loadAnalytics();
}

async function loadAnalytics() {
  analyticsContentEl.innerHTML = `<p class="empty-hint">Počítám statistiky a vykresluji grafy…</p>`;
  try {
    const res = await fetch('/api/analytics');
    const data = await res.json();
    const s = data.summary || {};
    const b = data.delayBuckets || {};

    const histMax = Math.max(1, b.onTime || 0, b.slight1to3 || 0, b.moderate3to5 || 0, b.heavyOver5 || 0);
    const histCols = [
      { label: 'Včas ≤1m', val: b.onTime || 0, color: '#22c55e' },
      { label: '1–3 min', val: b.slight1to3 || 0, color: '#eab308' },
      { label: '3–5 min', val: b.moderate3to5 || 0, color: '#f97316' },
      { label: '> 5 min', val: b.heavyOver5 || 0, color: '#ef4444' }
    ];

    // Build SVG Donut Chart for Tram Fleet Composition
    const fleet = (data.fleetComposition || []).slice(0, 7);
    const fleetTotal = Math.max(1, fleet.reduce((acc, f) => acc + f.count, 0));
    const palette = ['#d40000', '#2563eb', '#16a34a', '#f97316', '#8b5cf6', '#06b6d4', '#ec4899'];
    let cumulativePct = 0;
    const radius = 36;
    const circumference = 2 * Math.PI * radius;
    const donutSlices = fleet.map((f, idx) => {
      const pct = f.count / fleetTotal;
      const strokeDasharray = `${(pct * circumference).toFixed(2)} ${circumference.toFixed(2)}`;
      const strokeDashoffset = (-cumulativePct * circumference).toFixed(2);
      cumulativePct += pct;
      return `<circle cx="48" cy="48" r="${radius}" fill="transparent" stroke="${palette[idx % palette.length]}" stroke-width="16" stroke-dasharray="${strokeDasharray}" stroke-dashoffset="${strokeDashoffset}" />`;
    });

    const maxLineDelay = Math.max(60, ...(data.lineStats || []).map((l) => Math.max(0, l.avgDelaySec)));
    const sp = data.speedBuckets || {};
    const spdMax = Math.max(1, sp.stopped || 0, sp.slow1to15 || 0, sp.medium15to35 || 0, sp.fastOver35 || 0);
    const spdCols = [
      { label: 'Stojí ≤1', val: sp.stopped || 0, color: '#64748b' },
      { label: '1–15 km/h', val: sp.slow1to15 || 0, color: '#f59e0b' },
      { label: '15–35 km/h', val: sp.medium15to35 || 0, color: '#0ea5e9' },
      { label: '>35 km/h', val: sp.fastOver35 || 0, color: '#10b981' }
    ];

    const hourly = Array.isArray(data.hourlyProfile) ? data.hourlyProfile : new Array(24).fill(0);
    const hourlyMax = Math.max(1, ...hourly);
    const curHour = data.currentHour ?? new Date().getHours();

    analyticsContentEl.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Aktivní šaliny</span>
          <span class="kpi-value">${s.activeTrams || 0} vozů</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Nabídnutá kapacita</span>
          <span class="kpi-value">${(s.totalTramCapacity || 0).toLocaleString('cs-CZ')} os.</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Dochvilnost (≤1 min)</span>
          <span class="kpi-value" style="color:#16a34a;">${s.onTimePct ?? 100} %</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Prům. rychlost šalin</span>
          <span class="kpi-value" style="color:#0284c7;">${data.avgSpeeds?.tram ?? 0} km/h</span>
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-title">📊 Rozložení zpoždění v síti (živě)</div>
        <div class="histogram-bars">
          ${histCols
            .map((c) => {
              const hPct = Math.max(8, Math.round((c.val / histMax) * 100));
              return `
                <div class="hist-col">
                  <span class="hist-val">${c.val}</span>
                  <div class="hist-bar" style="height:${hPct}%;background:${c.color};"></div>
                  <span class="hist-lbl">${c.label}</span>
                </div>`;
            })
            .join('')}
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-title">⚡ Rychlostní profil aktivních šalin (GPS KORDIS)</div>
        <div class="histogram-bars">
          ${spdCols
            .map((c) => {
              const hPct = Math.max(8, Math.round((c.val / spdMax) * 100));
              return `
                <div class="hist-col">
                  <span class="hist-val">${c.val}</span>
                  <div class="hist-bar" style="height:${hPct}%;background:${c.color};"></div>
                  <span class="hist-lbl">${c.label}</span>
                </div>`;
            })
            .join('')}
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-title">📅 Dnešní jízdní řád IDS JMK v průběhu 24 hodin (${s.osmTracksActive ? 'OSM tratě' : 'GIS tratě'})</div>
        <div class="hourly-bars" title="Červený sloupec zvýrazňuje aktuální hodinu">
          ${hourly
            .map((val, hr) => {
              const hPct = Math.max(4, Math.round((val / hourlyMax) * 100));
              const lbl = hr % 3 === 0 ? String(hr) : '';
              return `
                <div class="hourly-col" title="${String(hr).padStart(2, '0')}:00 — ${val} spojů">
                  <div class="hourly-bar ${hr === curHour ? 'current' : ''}" style="height:${hPct}%;"></div>
                  <span class="hourly-lbl">${lbl}</span>
                </div>`;
            })
            .join('')}
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-title">🚋 Složení provozu šalin podle typu</div>
        <div class="donut-wrap">
          <svg width="96" height="96" viewBox="0 0 96 96" style="transform:rotate(-90deg);flex-shrink:0;">
            ${donutSlices.join('')}
            <text x="48" y="51" text-anchor="middle" font-size="13" font-weight="800" fill="#0f172a" transform="rotate(90 48 48)">${s.activeTrams || 0}</text>
          </svg>
          <div class="donut-legend">
            ${fleet
              .map(
                (f, idx) => `
              <div class="legend-item">
                <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                  <span class="legend-dot" style="background:${palette[idx % palette.length]}"></span>
                  <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${f.shortModel}</strong>
                </div>
                <span class="mono" style="color:#475569;">${f.count}× (${f.totalCapacity.toLocaleString('cs-CZ')} os.)</span>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-title">📈 Zpoždění &amp; nabízená kapacita šalinových linek</div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${(data.lineStats || [])
            .map((l) => {
              const pct = Math.min(100, Math.max(6, Math.round((Math.max(0, l.avgDelaySec) / maxLineDelay) * 100)));
              const minStr = (l.avgDelaySec / 60).toFixed(1);
              return `
                <div style="display:flex;align-items:center;gap:7px;font-size:11.5px;">
                  <span class="line-mini-badge" style="background:${l.color}">${l.lineName}</span>
                  <span class="mono" style="color:#64748b;min-width:68px;">${l.activeCount}× (${(l.totalCapacity || 0).toLocaleString('cs-CZ')})</span>
                  <div style="flex:1;" class="delay-bar-track"><div class="delay-bar-fill" style="width:${pct}%"></div></div>
                  <strong class="mono" style="min-width:48px;text-align:right;">${l.avgDelaySec > 0 ? '+' : ''}${minStr}m</strong>
                </div>`;
            })
            .join('')}
        </div>
      </div>

      <div class="chart-card">
        <div class="chart-title">⚡ Nejrychlejší šaliny právě teď</div>
        <div style="display:flex;flex-direction:column;gap:5px;">
          ${(data.fastestTrams || [])
            .map(
              (ft) => `
            <div class="fastest-row" data-vid="${ft.id}">
              <span class="line-mini-badge">${ft.lineName}</span>
              <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                <strong>${ft.shortModel}</strong> (${ft.displayLabel}) → ${ft.headsign}
              </div>
              <strong class="mono" style="color:#0284c7;">${ft.speedKmh} km/h</strong>
            </div>`
            )
            .join('')}
        </div>
      </div>
    `;

    analyticsContentEl.querySelectorAll('.fastest-row').forEach((row) => {
      row.addEventListener('click', () => {
        const vid = row.dataset.vid;
        const veh = vehiclesState.get(vid);
        if (veh) {
          selectVehicle(vid);
          map.easeTo({ center: [veh.renderLon, veh.renderLat], zoom: Math.max(map.getZoom(), 14.5), duration: 450 });
        }
      });
    });
  } catch (err) {
    analyticsContentEl.innerHTML = `<p class="empty-hint">Chyba načítání analytiky: ${err.message}</p>`;
  }
}

/* -------------------------------------------------------------------------- */
/*  60 FPS Animation Loop                                                     */
/* -------------------------------------------------------------------------- */

let fpsFrameCount = 0;
let fpsLastSample = performance.now();
let lastFrameTime = performance.now();
let lastDetailUiUpdate = 0;

function animate(now) {
  requestAnimationFrame(animate);

  const dtFrameSec = Math.min(Math.max(0.001, (now - lastFrameTime) / 1000), 0.055);
  lastFrameTime = now;

  fpsFrameCount++;
  if (now - fpsLastSample >= 1000) {
    const fps = Math.round((fpsFrameCount * 1000) / (now - fpsLastSample));
    statusFps.textContent = `${fps} FPS`;
    fpsFrameCount = 0;
    fpsLastSample = now;
  }

  if (!mapReady && map && map.isStyleLoaded()) {
    setupMapLayers();
  }
  if (!mapReady) return;
  const source = map.getSource('vehicles-source');
  if (!source) return;

  currentZoomBucket = map.getZoom() >= 13.8 ? 1 : 0;

  const features = [];
  let visibleCount = 0;

  for (const v of vehiclesState.values()) {
    const visible = matchesFilter(v);

    if (v.vehicleType === 'tram') {
      updateTramKinematics(v, dtFrameSec, now);
    } else {
      const dt = clamp((now - v.motionOriginTime) / 1000, 0, MAX_DEAD_RECKONING_SEC);
      let targetLon = v.rawLon;
      let targetLat = v.rawLat;
      let targetBearing = v.rawBearing;

      if (v.rawSpeed > SNAP_MIN_SPEED_MPS && dt > 0) {
        const distMeters = v.rawSpeed * dt;
        const rad = v.rawBearing * DEG_TO_RAD;
        targetLat = v.rawLat + (distMeters * Math.cos(rad)) / EARTH_METERS_PER_DEG_LAT;
        targetLon =
          v.rawLon +
          (distMeters * Math.sin(rad)) /
            (EARTH_METERS_PER_DEG_LAT * Math.max(0.2, Math.cos(v.rawLat * DEG_TO_RAD)));
      }

      if (snapEnabled && v.rawSpeed > SNAP_MIN_SPEED_MPS && v.shapeId) {
        const shapeEntry = shapesMap.get(v.shapeId);
        if (shapeEntry) {
          const snapRes = snapRoadVehicleToShape(shapeEntry, targetLon, targetLat, targetBearing, v);
          v.isSnapped = snapRes.snapped;
          v.lastSnapDist = snapRes.dist;
          if (snapRes.snapped) {
            targetLon = snapRes.lon;
            targetLat = snapRes.lat;
            targetBearing = snapRes.bearing;
          }
        }
      } else {
        v.isSnapped = false;
        v.lastSnapDist = null;
      }

      const lerpElapsed = now - v.lerpStartTime;
      if (lerpElapsed < LERP_DURATION_MS) {
        const alpha = easeOutCubic(Math.max(0, lerpElapsed / LERP_DURATION_MS));
        v.renderLon = v.lerpFromLon + (targetLon - v.lerpFromLon) * alpha;
        v.renderLat = v.lerpFromLat + (targetLat - v.lerpFromLat) * alpha;
        v.renderBearing = lerpAngle(v.lerpFromBearing, targetBearing, alpha);
      } else {
        v.renderLon = targetLon;
        v.renderLat = targetLat;
        v.renderBearing = lerpAngle(v.renderBearing, targetBearing, 0.28);
      }
    }

    if (!visible) continue;

    visibleCount++;
    const isSelected = v.id === selectedVehicleId;
    const badgeIcon = ensureBadgeSprite(v, isSelected, currentZoomBucket);
    const arrowIcon = `arrow-${v.vehicleType}${isSelected ? '-sel' : ''}`;

    features.push({
      type: 'Feature',
      id: v.id,
      properties: {
        id: v.id,
        lineName: v.lineName,
        vehicleType: v.vehicleType,
        bearing: v.renderBearing,
        arrowIcon,
        badgeIcon,
        selected: isSelected ? 1 : 0
      },
      geometry: {
        type: 'Point',
        coordinates: [v.renderLon, v.renderLat]
      }
    });
  }

  source.setData({ type: 'FeatureCollection', features });

  const totalCount = vehiclesState.size;
  statusVehicles.textContent =
    visibleCount === totalCount ? `${totalCount}` : `${visibleCount} / ${totalCount}`;

  if (selectedVehicleId) {
    const sel = vehiclesState.get(selectedVehicleId);
    if (sel) {
      if (followSelected) map.jumpTo({ center: [sel.renderLon, sel.renderLat] });
      if (now - lastDetailUiUpdate >= 120) {
        renderDetailCard(sel);
        lastDetailUiUpdate = now;
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Data Loaders & MapLibre Layer Setup                                       */
/* -------------------------------------------------------------------------- */

let staticLoadStarted = false;
async function loadTramTracks() {
  try {
    const res = await fetch('/api/tram-tracks?v=5', { cache: 'no-store' });
    if (!res.ok) return false;
    tramTracksGeoJson = await res.json();
    railSegmentsList.length = 0;
    for (const f of tramTracksGeoJson.features || []) {
      const coords = f.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      railSegmentsList.push({
        coords,
        maxspeed: f.properties?.maxspeed || 50,
        bbox: computeBBox(coords),
        cumDistM: computeCumulativeDistances(coords)
      });
    }
    if (mapReady && map.getSource('tram-tracks-source')) {
      map.getSource('tram-tracks-source').setData(tramTracksGeoJson);
    }
    return true;
  } catch {
    return false;
  }
}

async function loadShapes() {
  try {
    const res = await fetch('/api/shapes?v=5', { cache: 'no-store' });
    if (res.status === 503) {
      loadingToastText.textContent = 'Server připravuje data KORDIS JMK a kolejovou síť…';
      return false;
    }
    if (!res.ok) return false;
    const geojson = await res.json();
    shapesMap.clear();
    for (const f of geojson.features || []) {
      const shapeId = f.properties?.shape_id || f.id;
      const coords = f.geometry?.coordinates;
      if (!shapeId || !Array.isArray(coords) || coords.length < 2) continue;
      const cumDistM = computeCumulativeDistances(coords);
      shapesMap.set(shapeId, {
        feature: f,
        coords,
        bbox: computeBBox(coords),
        cumDistM,
        totalLen: cumDistM[cumDistM.length - 1]
      });
    }
    for (const v of vehiclesState.values()) {
      if (v.vehicleType === 'tram') syncTramToRoute(v);
    }
    if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
      updateSelectedRouteLayer(vehiclesState.get(selectedVehicleId));
    }
    return true;
  } catch {
    return false;
  }
}

async function loadStops() {
  try {
    const res = await fetch('/api/stops');
    if (!res.ok) return false;
    stopsGeoJson = await res.json();
    if (mapReady && map.getSource('stops-source')) {
      map.getSource('stops-source').setData(stopsGeoJson);
    }
    return true;
  } catch {
    return false;
  }
}

async function loadInitialStaticData() {
  if (staticLoadStarted) return;
  staticLoadStarted = true;

  const fallbackTimer = setTimeout(() => {
    loadingToast.classList.add('hidden');
  }, 4500);

  const [tracksOk, shapesOk] = await Promise.all([loadTramTracks(), loadShapes(), loadStops()]);
  if (!tracksOk || !shapesOk) {
    staticLoadStarted = false;
    setTimeout(loadInitialStaticData, 1500);
    return;
  }
  clearTimeout(fallbackTimer);
  loadingToast.classList.add('hidden');
}

function createDisruptionSprite(category) {
  const size = 64;
  const cx = size / 2;
  const cy = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.55)';
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.moveTo(cx, 8);
  ctx.lineTo(cx + 23, 52);
  ctx.lineTo(cx - 23, 52);
  ctx.closePath();
  ctx.fillStyle = category === 'emergency' ? '#dc2626' : '#f59e0b';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 26px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', cx, 36);
  return ctx.getImageData(0, 0, size, size);
}

const THEME_TRACK_COLORS = {
  dpmb: { casing: '#450a0a', rail: '#e11d48' },
  dispatch: { casing: '#022c3d', rail: '#00f0ff' },
  retro: { casing: '#111111', rail: '#ff3b1d' },
  emerald: { casing: '#064e3b', rail: '#059669' }
};

function applyTheme(themeKey) {
  activeTheme = THEME_TRACK_COLORS[themeKey] ? themeKey : 'dpmb';
  if (activeTheme === 'dpmb') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = activeTheme;
  }
  localStorage.setItem('betterdpmb_theme', activeTheme);
  themeButtons.forEach((b) => b.classList.toggle('active', b.dataset.themeBtn === activeTheme));

  const colors = THEME_TRACK_COLORS[activeTheme];
  if (mapReady) {
    if (map.getLayer('tram-tracks-casing')) map.setPaintProperty('tram-tracks-casing', 'line-color', colors.casing);
    if (map.getLayer('tram-tracks-layer')) map.setPaintProperty('tram-tracks-layer', 'line-color', colors.rail);
  }
}

function setupMapLayers() {
  if (!map || !map.getStyle()) return;
  if (map.getSource('vehicles-source')) {
    mapReady = true;
    return;
  }

  registeredIcons.clear();

  const addImgSafe = (id, data) => {
    if (!map.hasImage(id)) {
      map.addImage(id, data, { pixelRatio: 2 });
    }
  };

  for (const t of ['tram', 'trolleybus', 'bus', 'train']) {
    addImgSafe(`arrow-${t}`, createDirectionArrowSprite(t, false));
    addImgSafe(`arrow-${t}-sel`, createDirectionArrowSprite(t, true));
  }
  addImgSafe('disruption-emergency', createDisruptionSprite('emergency'));
  addImgSafe('disruption-planned', createDisruptionSprite('planned'));

  const trackColors = THEME_TRACK_COLORS[activeTheme] || THEME_TRACK_COLORS.dpmb;

  // 1. Smooth OSM Brno Tram Tracks (clean casing + smooth rail line)
  map.addSource('tram-tracks-source', { type: 'geojson', data: tramTracksGeoJson });
  map.addLayer({
    id: 'tram-tracks-casing',
    type: 'line',
    source: 'tram-tracks-source',
    layout: { visibility: showRails ? 'visible' : 'none', 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': trackColors.casing,
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2.0, 14, 3.2, 17, 4.4],
      'line-opacity': 0.3
    }
  });
  map.addLayer({
    id: 'tram-tracks-layer',
    type: 'line',
    source: 'tram-tracks-source',
    layout: { visibility: showRails ? 'visible' : 'none', 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': trackColors.rail,
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.0, 14, 1.8, 17, 2.6],
      'line-opacity': 0.92
    }
  });

  // 2. Delay Heatmap Layer
  map.addSource('delay-heatmap-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] }
  });
  map.addLayer({
    id: 'delay-heatmap-layer',
    type: 'heatmap',
    source: 'delay-heatmap-source',
    layout: { visibility: showHeatmap ? 'visible' : 'none' },
    paint: {
      'heatmap-weight': ['get', 'weight'],
      'heatmap-intensity': 1.2,
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 11, 24, 15, 44],
      'heatmap-opacity': 0.72
    }
  });

  // 3. Highlighted Route for Selected Vehicle
  map.addSource('selected-route-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] }
  });
  map.addLayer({
    id: 'selected-route-glow',
    type: 'line',
    source: 'selected-route-source',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#d40000', 'line-width': 11, 'line-opacity': 0.25, 'line-blur': 4 }
  });
  map.addLayer({
    id: 'selected-route-line',
    type: 'line',
    source: 'selected-route-source',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#d40000', 'line-width': 3.8, 'line-opacity': 0.95 }
  });

  // 4. Tram Stops Layer (clickable for ELP & SQLite stats)
  map.addSource('stops-source', { type: 'geojson', data: stopsGeoJson });
  map.addLayer({
    id: 'stops-layer',
    type: 'circle',
    source: 'stops-source',
    minzoom: 12.2,
    layout: { visibility: showStops ? 'visible' : 'none' },
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3.5, 15, 6.2],
      'circle-color': [
        'case',
        ['==', ['get', 'avgDelaySec'], null],
        '#38bdf8',
        ['<=', ['get', 'avgDelaySec'], 60],
        '#22c55e',
        ['<=', ['get', 'avgDelaySec'], 180],
        '#f59e0b',
        '#ef4444'
      ],
      'circle-stroke-width': 1.8,
      'circle-stroke-color': '#ffffff'
    }
  });

  // 5. Disruptions & Planned Closures Markers Layer
  map.addSource('disruptions-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] }
  });
  map.addLayer({
    id: 'disruptions-layer',
    type: 'symbol',
    source: 'disruptions-source',
    layout: {
      visibility: showDisruptions ? 'visible' : 'none',
      'icon-image': ['get', 'icon'],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.55, 13, 0.78, 16, 0.95]
    }
  });

  // 6. Live Vehicles Layers
  map.addSource('vehicles-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] }
  });

  map.addLayer({
    id: 'vehicles-arrow-layer',
    type: 'symbol',
    source: 'vehicles-source',
    layout: {
      'icon-image': ['get', 'arrowIcon'],
      'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.56, 13, 0.85, 16, 1.05],
      'symbol-sort-key': ['get', 'selected']
    }
  });

  map.addLayer({
    id: 'vehicles-badge-layer',
    type: 'symbol',
    source: 'vehicles-source',
    layout: {
      'icon-image': ['get', 'badgeIcon'],
      'icon-rotation-alignment': 'viewport',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.54, 13, 0.82, 16, 1.0],
      'symbol-sort-key': ['get', 'selected']
    }
  });

  mapReady = true;
  updateDisruptionsMapSource();
  updateHeatmapSource();
  if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
    updateSelectedRouteLayer(vehiclesState.get(selectedVehicleId));
  }
}

function initMap() {
  map = new maplibregl.Map({
    container: 'map',
    style: BASEMAPS[activeBasemap],
    center: BRNO_CENTER,
    zoom: INITIAL_ZOOM,
    pitchWithRotate: false,
    attributionControl: true
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');

  map.on('load', () => {
    setupMapLayers();
    loadInitialStaticData();
  });

  map.on('style.load', () => setupMapLayers());
  map.on('styledata', () => {
    if (!mapReady && map.isStyleLoaded()) setupMapLayers();
  });

  const onVehicleClick = (e) => {
    if (!e.features || e.features.length === 0) return;
    const id = e.features[0].properties?.id;
    if (id) {
      e.preventDefault();
      selectVehicle(id);
    }
  };

  map.on('click', 'vehicles-badge-layer', onVehicleClick);
  map.on('click', 'vehicles-arrow-layer', onVehicleClick);

  map.on('click', 'disruptions-layer', (e) => {
    if (!e.features || e.features.length === 0) return;
    const did = e.features[0].properties?.id;
    openDisruptionsDrawer(did || null);
  });

  map.on('click', 'stops-layer', (e) => {
    if (!e.features || e.features.length === 0) return;
    const vHits = map.queryRenderedFeatures(e.point, { layers: ['vehicles-badge-layer', 'vehicles-arrow-layer', 'disruptions-layer'] });
    if (vHits.length > 0) return;
    const stopId = e.features[0].properties?.stopId;
    if (stopId) openStopStatsDrawer(stopId);
  });

  map.on('click', (e) => {
    const hits = map.queryRenderedFeatures(e.point, {
      layers: ['vehicles-badge-layer', 'vehicles-arrow-layer', 'stops-layer', 'disruptions-layer']
    });
    if (hits.length === 0 && selectedVehicleId) {
      clearSelection();
    }
  });

  for (const layerId of ['vehicles-badge-layer', 'vehicles-arrow-layer', 'stops-layer', 'disruptions-layer']) {
    map.on('mouseenter', layerId, () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', layerId, () => {
      map.getCanvas().style.cursor = '';
    });
  }

  map.on('dragstart', () => {
    if (followSelected) {
      followSelected = false;
      followVehicleBtn.classList.remove('active');
      followVehicleBtn.textContent = '📍 Sledovat vůz kamerou';
    }
  });
}

function switchBasemap(key) {
  if (!BASEMAPS[key] || key === activeBasemap) return;
  activeBasemap = key;
  mapReady = false;
  map.setStyle(BASEMAPS[key], { diff: false });
  if (typeof BASEMAPS[key] === 'object') {
    requestAnimationFrame(() => {
      if (!mapReady && map.isStyleLoaded()) setupMapLayers();
    });
  }
}

/* -------------------------------------------------------------------------- */
/*  WebSocket + SSE Connection                                                */
/* -------------------------------------------------------------------------- */

function connectRealtime() {
  connDot.className = 'conn-dot connecting';
  connText.textContent = 'Připojování…';

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  let sse = null;

  function startSseFallback() {
    if (sse) return;
    sse = new EventSource('/api/stream');
    sse.onopen = () => {
      connDot.className = 'conn-dot live';
      connText.textContent = 'Živě (SSE)';
    };
    sse.onmessage = (event) => {
      try {
        handleVehicleSnapshot(JSON.parse(event.data));
        connDot.className = 'conn-dot live';
        connText.textContent = 'Živě (SSE)';
      } catch {}
    };
    sse.onerror = () => {
      connDot.className = 'conn-dot offline';
      connText.textContent = 'Odpojeno';
    };
  }

  try {
    ws = new WebSocket(`${proto}//${location.host}`);
  } catch {
    startSseFallback();
    return;
  }

  let opened = false;
  ws.onopen = () => {
    opened = true;
    connDot.className = 'conn-dot live';
    connText.textContent = 'Živě (WS)';
  };
  ws.onmessage = (event) => {
    try {
      handleVehicleSnapshot(JSON.parse(event.data));
    } catch {}
  };
  ws.onerror = () => {
    if (!opened) {
      ws.close();
      startSseFallback();
    }
  };
  ws.onclose = () => {
    if (!opened) {
      startSseFallback();
      return;
    }
    connDot.className = 'conn-dot offline';
    connText.textContent = 'Znovu připojuji…';
    setTimeout(connectRealtime, 2500);
  };
}

/* -------------------------------------------------------------------------- */
/*  UI Event Listeners                                                        */
/* -------------------------------------------------------------------------- */

filterButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    filterButtons.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.filter || 'all';
  });
});

basemapButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    basemapButtons.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    switchBasemap(btn.dataset.basemap);
  });
});

themeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    applyTheme(btn.dataset.themeBtn);
  });
});

searchInput.addEventListener('input', (e) => {
  searchQuery = e.target.value.trim().toLowerCase();
  clearSearchBtn.classList.toggle('hidden', searchQuery.length === 0);
});

clearSearchBtn.addEventListener('click', () => {
  searchInput.value = '';
  searchQuery = '';
  clearSearchBtn.classList.add('hidden');
  searchInput.focus();
});

railsToggle.addEventListener('change', (e) => {
  showRails = e.target.checked;
  if (mapReady) {
    const vis = showRails ? 'visible' : 'none';
    if (map.getLayer('tram-tracks-casing')) map.setLayoutProperty('tram-tracks-casing', 'visibility', vis);
    if (map.getLayer('tram-tracks-layer')) map.setLayoutProperty('tram-tracks-layer', 'visibility', vis);
  }
});

stopsToggle.addEventListener('change', (e) => {
  showStops = e.target.checked;
  if (mapReady && map.getLayer('stops-layer')) {
    map.setLayoutProperty('stops-layer', 'visibility', showStops ? 'visible' : 'none');
  }
});

snapToggle.addEventListener('change', (e) => {
  snapEnabled = e.target.checked;
});

heatmapToggle.addEventListener('change', (e) => {
  showHeatmap = e.target.checked;
  if (mapReady && map.getLayer('delay-heatmap-layer')) {
    map.setLayoutProperty('delay-heatmap-layer', 'visibility', showHeatmap ? 'visible' : 'none');
    if (showHeatmap) updateHeatmapSource();
  }
});

disruptionsToggle.addEventListener('change', (e) => {
  showDisruptions = e.target.checked;
  if (mapReady && map.getLayer('disruptions-layer')) {
    map.setLayoutProperty('disruptions-layer', 'visibility', showDisruptions ? 'visible' : 'none');
  }
});

detailDisruptionBanner.addEventListener('click', () => {
  openDisruptionsDrawer(detailDisruptionBanner.dataset.did || null);
});

toggleHudBtn.addEventListener('click', () => {
  hudPanel.classList.toggle('collapsed');
});

closeDetailBtn.addEventListener('click', clearSelection);

btnToggleInfo.addEventListener('click', () => {
  extraTelemetryPanel.classList.toggle('hidden');
  btnToggleInfo.classList.toggle('active', !extraTelemetryPanel.classList.contains('hidden'));
});

btnOpenTimetable.addEventListener('click', () => {
  if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
    openTimetableForVehicle(vehiclesState.get(selectedVehicleId));
  }
});

detailStopBtn.addEventListener('click', () => {
  if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
    const v = vehiclesState.get(selectedVehicleId);
    openStopStatsDrawer(v.currentStopBaseId || null);
  }
});

followVehicleBtn.addEventListener('click', () => {
  followSelected = !followSelected;
  followVehicleBtn.classList.toggle('active', followSelected);
  followVehicleBtn.textContent = followSelected ? '📍 Sleduji vůz ✓' : '📍 Sledovat vůz kamerou';
  if (followSelected && selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
    const sel = vehiclesState.get(selectedVehicleId);
    map.easeTo({ center: [sel.renderLon, sel.renderLat], duration: 350 });
  }
});

openStatsBtn.addEventListener('click', () => openStopStatsDrawer());
openAnalyticsBtn.addEventListener('click', () => openAnalyticsDrawer());
openDisruptionsBtn.addEventListener('click', () => openDisruptionsDrawer());
openAiBtn.addEventListener('click', () => openAiDrawer());
closeDrawerBtn.addEventListener('click', () => sideDrawer.classList.add('hidden'));

tabTimetable.addEventListener('click', () => {
  if (selectedVehicleId && vehiclesState.has(selectedVehicleId)) {
    openTimetableForVehicle(vehiclesState.get(selectedVehicleId));
  } else {
    switchDrawerTab('timetable');
  }
});
tabDisruptions.addEventListener('click', () => openDisruptionsDrawer());
tabStopStats.addEventListener('click', () => openStopStatsDrawer());
tabAnalytics.addEventListener('click', () => openAnalyticsDrawer());
tabAi.addEventListener('click', () => openAiDrawer());

/* -------------------------------------------------------------------------- */
/*  Gemini AI Dispečer Chat                                                   */
/* -------------------------------------------------------------------------- */

let aiInteractionId = null;
let aiBusy = false;

function formatAiText(raw) {
  const escaped = String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>)/gs, '<ul>$1</ul>')
    .replace(/<\/ul>\s*<ul>/g, '')
    .replace(/\n{2,}/g, '<br><br>')
    .replace(/\n/g, '<br>');
}

function appendAiMessage(role, htmlContent, toolsUsed = []) {
  const wrap = document.createElement('div');
  wrap.className = `ai-msg ai-msg-${role}`;
  const bubble = document.createElement('div');
  bubble.className = 'ai-msg-bubble';
  bubble.innerHTML = htmlContent;
  if (toolsUsed.length > 0) {
    const toolsBadge = document.createElement('div');
    toolsBadge.className = 'ai-tools-used';
    toolsBadge.textContent = `🔧 Data: ${toolsUsed.join(', ')}`;
    bubble.appendChild(toolsBadge);
  }
  wrap.appendChild(bubble);
  aiMessagesEl.appendChild(wrap);
  aiMessagesEl.scrollTop = aiMessagesEl.scrollHeight;
  return wrap;
}

async function checkAiStatus() {
  try {
    const res = await fetch('/api/ai/status');
    const data = await res.json();
    aiKeyWarning.classList.toggle('hidden', Boolean(data.configured));
  } catch {
    // ignore transient network error
  }
}

function openAiDrawer() {
  sideDrawer.classList.remove('hidden');
  switchDrawerTab('ai');

  drawerBadge.textContent = '✨';
  drawerBadge.style.background = 'linear-gradient(135deg, #6366f1, #06b6d4)';
  drawerTitle.textContent = 'AI Dispečer';
  drawerSubtitle.textContent = 'Gemini 4 Hydrogen • Živá data MHD';

  checkAiStatus();
  setTimeout(() => aiInput?.focus(), 60);
}

async function sendAiMessage(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || aiBusy) return;

  aiBusy = true;
  aiSendBtn.disabled = true;
  aiInput.value = '';

  appendAiMessage('user', formatAiText(trimmed));
  const loadingMsg = appendAiMessage('assistant', '<span class="ai-typing">Analyzuji živá data DPMB…</span>');

  try {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: trimmed,
        previousInteractionId: aiInteractionId,
        selectedVehicleId: selectedVehicleId || null
      })
    });
    const data = await res.json();
    loadingMsg.remove();

    if (!res.ok) {
      if (data.code === 'NO_API_KEY') {
        aiKeyWarning.classList.remove('hidden');
      }
      appendAiMessage('assistant', `⚠️ ${formatAiText(data.error || 'Chyba při komunikaci s AI.')}`);
      return;
    }

    aiInteractionId = data.interactionId || aiInteractionId;
    appendAiMessage('assistant', formatAiText(data.reply), data.toolsUsed || []);
  } catch (err) {
    loadingMsg.remove();
    appendAiMessage('assistant', `⚠️ Chyba sítě: ${formatAiText(err.message)}`);
  } finally {
    aiBusy = false;
    aiSendBtn.disabled = false;
    aiInput.focus();
  }
}

aiForm.addEventListener('submit', (e) => {
  e.preventDefault();
  sendAiMessage(aiInput.value);
});

aiResetBtn.addEventListener('click', () => {
  aiInteractionId = null;
  aiMessagesEl.innerHTML = '';
  appendAiMessage(
    'assistant',
    'Nová konverzace zahájena. Zeptej se na aktuální provoz, zpoždění, linky, výluky nebo statistiky zastávek!'
  );
});

document.querySelectorAll('.ai-prompt-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const prompt = btn.getAttribute('data-prompt');
    if (prompt) sendAiMessage(prompt);
  });
});
togglePlannedBtn.addEventListener('click', () => {
  includePlannedDisruptions = !includePlannedDisruptions;
  updateDisruptionsMapSource();
  renderDisruptionsList();
});
togglePastBtn.addEventListener('click', () => {
  includePastDisruptions = !includePastDisruptions;
  renderDisruptionsList();
});
refreshDisruptionsBtn.addEventListener('click', () => loadDisruptions());
statsStopSearch.addEventListener('input', () => loadAllStopsStats());
refreshStatsBtn.addEventListener('click', () => loadAllStopsStats());
resetStopStatsBtn.addEventListener('click', async () => {
  resetStopStatsBtn.disabled = true;
  try {
    const res = await fetch('/api/stats/stops', { method: 'DELETE' });
    const data = await res.json();
    selectedStopStatsEl.classList.add('hidden');
    selectedStopStatsEl.innerHTML = '';
    await Promise.all([loadAllStopsStats(), loadStops()]);
    if (!drawerAnalyticsPane.classList.contains('hidden')) loadAnalytics();
    if (data.ok) {
      stopsStatsListEl.innerHTML = `<p class="empty-hint">🗑️ Promazáno (${data.deletedSamples || 0} odjezdů). Průměrné zpoždění bylo vynulováno a databáze sbírá nová data.</p>`;
    }
  } catch (err) {
    stopsStatsListEl.innerHTML = `<p class="empty-hint">Chyba při promazání: ${err.message}</p>`;
  } finally {
    resetStopStatsBtn.disabled = false;
  }
});
refreshAnalyticsBtn.addEventListener('click', () => loadAnalytics());

setInterval(async () => {
  if (!mapReady) return;
  await loadStops();
}, 8000);
setInterval(loadDisruptions, 60000);

// Bootstrap immediately
applyTheme(activeTheme);
initMap();
loadInitialStaticData();
loadDisruptions();
connectRealtime();
fetch('/api/vehicles')
  .then((r) => (r.ok ? r.json() : null))
  .then((data) => {
    if (data && data.count > 0) handleVehicleSnapshot(data);
  })
  .catch(() => {});

requestAnimationFrame(animate);
