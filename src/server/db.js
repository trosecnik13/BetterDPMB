const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { CACHE_DIR, SQLITE_DB_PATH, SQLITE_RETENTION_DAYS } = require('./config');

let db = null;
let stmtInsertSample = null;
let stmtUpsertStat = null;
let stmtGetStopStats = null;
let stmtGetAllTramStopStats = null;
let stmtGetAllModeStopStats = null;
let stmtGetRecentStopSamples = null;
let stmtGetSamplesCount = null;
let stmtGetTramLineAgg = null;
let stmtGetAiStopStats = null;
let stmtDeleteAllSamples = null;
let stmtDeleteAllStats = null;
let stmtDeleteStopSamples = null;
let stmtDeleteStopStats = null;
let stmtPruneOldSamples = null;

const recordedDepartures = new Set();

function initDatabase(dbPath = SQLITE_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
  db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS stop_delay_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stop_norm_id TEXT NOT NULL,
      stop_name TEXT NOT NULL,
      line_name TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      trip_id TEXT NOT NULL,
      vehicle_label TEXT NOT NULL,
      delay_sec INTEGER NOT NULL,
      recorded_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_samples_stop_line
      ON stop_delay_samples (stop_norm_id, line_name);
    CREATE INDEX IF NOT EXISTS idx_samples_recorded_at
      ON stop_delay_samples (recorded_at DESC);

    CREATE TABLE IF NOT EXISTS stop_line_stats (
      stop_norm_id TEXT NOT NULL,
      stop_name TEXT NOT NULL,
      line_name TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      sum_delay_sec REAL NOT NULL DEFAULT 0,
      avg_delay_sec REAL NOT NULL DEFAULT 0,
      max_delay_sec INTEGER NOT NULL DEFAULT 0,
      min_delay_sec INTEGER NOT NULL DEFAULT 0,
      last_updated INTEGER NOT NULL,
      PRIMARY KEY (stop_norm_id, line_name)
    );
  `);

  stmtInsertSample = db.prepare(`
    INSERT INTO stop_delay_samples (
      stop_norm_id, stop_name, line_name, vehicle_type,
      trip_id, vehicle_label, delay_sec, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmtUpsertStat = db.prepare(`
    INSERT INTO stop_line_stats (
      stop_norm_id, stop_name, line_name, vehicle_type,
      sample_count, sum_delay_sec, avg_delay_sec,
      max_delay_sec, min_delay_sec, last_updated
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
    ON CONFLICT (stop_norm_id, line_name) DO UPDATE SET
      stop_name = excluded.stop_name,
      vehicle_type = excluded.vehicle_type,
      sample_count = stop_line_stats.sample_count + 1,
      sum_delay_sec = stop_line_stats.sum_delay_sec + excluded.sum_delay_sec,
      avg_delay_sec = (stop_line_stats.sum_delay_sec + excluded.sum_delay_sec) / (stop_line_stats.sample_count + 1),
      max_delay_sec = MAX(stop_line_stats.max_delay_sec, excluded.max_delay_sec),
      min_delay_sec = MIN(stop_line_stats.min_delay_sec, excluded.min_delay_sec),
      last_updated = excluded.last_updated
  `);

  stmtGetStopStats = db.prepare(`
    SELECT stop_norm_id, stop_name, line_name, vehicle_type,
           sample_count, avg_delay_sec, max_delay_sec, min_delay_sec, last_updated
    FROM stop_line_stats
    WHERE stop_norm_id = ?
    ORDER BY CAST(line_name AS INTEGER) ASC, line_name ASC
  `);

  stmtGetAllTramStopStats = db.prepare(`
    SELECT stop_norm_id, stop_name, line_name, vehicle_type,
           sample_count, sum_delay_sec, avg_delay_sec, max_delay_sec, min_delay_sec, last_updated
    FROM stop_line_stats
    WHERE vehicle_type = 'tram'
    ORDER BY stop_name ASC
  `);

  stmtGetAllModeStopStats = db.prepare(`
    SELECT stop_norm_id, stop_name, line_name, vehicle_type,
           sample_count, sum_delay_sec, avg_delay_sec, max_delay_sec, min_delay_sec, last_updated
    FROM stop_line_stats
    ORDER BY stop_name ASC
  `);

  stmtGetRecentStopSamples = db.prepare(`
    SELECT line_name, vehicle_label, trip_id, delay_sec, recorded_at
    FROM stop_delay_samples
    WHERE stop_norm_id = ?
    ORDER BY recorded_at DESC
    LIMIT 25
  `);

  stmtGetSamplesCount = db.prepare('SELECT COUNT(*) AS cnt FROM stop_delay_samples');
  stmtGetTramLineAgg = db.prepare(`
    SELECT line_name, SUM(sample_count) AS samples, SUM(sum_delay_sec) AS sum_delay
    FROM stop_line_stats
    WHERE vehicle_type = 'tram'
    GROUP BY line_name
  `);
  stmtGetAiStopStats = db.prepare(`
    SELECT stop_name, line_name, vehicle_type, sample_count, avg_delay_sec, max_delay_sec
    FROM stop_line_stats
    WHERE sample_count >= 1
    ORDER BY avg_delay_sec DESC
  `);

  stmtDeleteAllSamples = db.prepare('DELETE FROM stop_delay_samples');
  stmtDeleteAllStats = db.prepare('DELETE FROM stop_line_stats');
  stmtDeleteStopSamples = db.prepare('DELETE FROM stop_delay_samples WHERE stop_norm_id = ?');
  stmtDeleteStopStats = db.prepare('DELETE FROM stop_line_stats WHERE stop_norm_id = ?');
  stmtPruneOldSamples = db.prepare('DELETE FROM stop_delay_samples WHERE recorded_at < ?');

  pruneOldSamples();
  console.log('[SQLite] Initialized stop delay database at', dbPath);
}

function isReady() {
  return db !== null;
}

function pruneOldSamples(retentionDays = SQLITE_RETENTION_DAYS) {
  if (!stmtPruneOldSamples) return 0;
  const cutoffMs = Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
  try {
    const res = stmtPruneOldSamples.run(cutoffMs);
    const deleted = Number(res?.changes || 0);
    if (deleted > 0) {
      console.log(`[SQLite] Pruned ${deleted} delay samples older than ${retentionDays} days`);
    }
    return deleted;
  } catch (err) {
    console.warn('[SQLite] Failed to prune old samples:', err.message);
    return 0;
  }
}

function recordStopDepartureDelay(stopBaseId, stopName, lineName, vehicleType, tripId, vehicleLabel, delaySec, dateKey) {
  if (!db || !stopBaseId || !stopName || !lineName || delaySec === null || !Number.isFinite(delaySec)) return;
  const dedupeKey = `${dateKey}_${tripId}_${stopBaseId}`;
  if (recordedDepartures.has(dedupeKey)) return;
  recordedDepartures.add(dedupeKey);

  if (recordedDepartures.size > 120000) {
    const it = recordedDepartures.values();
    for (let i = 0; i < 30000; i++) {
      const next = it.next();
      if (next.done) break;
      recordedDepartures.delete(next.value);
    }
  }

  const nowMs = Date.now();
  const roundedDelay = Math.round(delaySec);
  try {
    stmtInsertSample.run(stopBaseId, stopName, lineName, vehicleType, tripId, vehicleLabel, roundedDelay, nowMs);
    stmtUpsertStat.run(
      stopBaseId,
      stopName,
      lineName,
      vehicleType,
      roundedDelay,
      roundedDelay,
      roundedDelay,
      roundedDelay,
      nowMs
    );
  } catch (err) {
    console.warn('[SQLite] Failed to record sample:', err.message);
  }
}

function getAllStopStats(mode = 'tram') {
  if (!db) return [];
  if (mode === 'all') return stmtGetAllModeStopStats.all();
  return stmtGetAllTramStopStats.all();
}

function getStopStats(stopId) {
  if (!db) return [];
  return stmtGetStopStats.all(stopId);
}

function getRecentStopSamples(stopId) {
  if (!db) return [];
  return stmtGetRecentStopSamples.all(stopId);
}

function getSamplesCount() {
  if (!db) return 0;
  return stmtGetSamplesCount.get()?.cnt || 0;
}

function getTramLineAggregates() {
  if (!db) return [];
  return stmtGetTramLineAgg.all();
}

function getAiStopStatsRows() {
  if (!db) return [];
  return stmtGetAiStopStats.all();
}

function clearAllStats() {
  if (!db) throw new Error('Database not ready');
  const r1 = stmtDeleteAllSamples.run();
  const r2 = stmtDeleteAllStats.run();
  recordedDepartures.clear();
  return {
    deletedSamples: Number(r1?.changes || 0),
    deletedStats: Number(r2?.changes || 0)
  };
}

function clearStopStats(stopId) {
  if (!db) throw new Error('Database not ready');
  const r1 = stmtDeleteStopSamples.run(stopId);
  const r2 = stmtDeleteStopStats.run(stopId);
  const suffix = `_${stopId}`;
  for (const k of recordedDepartures) {
    if (k.endsWith(suffix)) recordedDepartures.delete(k);
  }
  return {
    deletedSamples: Number(r1?.changes || 0),
    deletedStats: Number(r2?.changes || 0)
  };
}

function closeDatabase() {
  if (!db) return;
  try {
    db.close();
    console.log('[SQLite] Database closed cleanly');
  } catch (err) {
    console.warn('[SQLite] Error closing database:', err.message);
  } finally {
    db = null;
  }
}

module.exports = {
  initDatabase,
  isReady,
  pruneOldSamples,
  recordStopDepartureDelay,
  getAllStopStats,
  getStopStats,
  getRecentStopSamples,
  getSamplesCount,
  getTramLineAggregates,
  getAiStopStatsRows,
  clearAllStats,
  clearStopStats,
  closeDatabase
};
