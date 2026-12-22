const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const { PORT, POLL_INTERVAL_MS, CACHE_MAX_AGE_MS } = require('./src/server/config');
const { initDatabase, pruneOldSamples, closeDatabase } = require('./src/server/db');
const { gtfsState, loadStaticGtfs } = require('./src/server/gtfs');
const {
  setWebSocketServer,
  pollRealtimeFeed,
  closeAllSseClients,
  getLatestSnapshot,
  getLatestSnapshotJson
} = require('./src/server/realtime');
const { fetchDpmbDisruptions } = require('./src/server/disruptions');
const { registerRoutes } = require('./src/server/routes');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, perMessageDeflate: true });

setWebSocketServer(wss);
registerRoutes(app);

wss.on('connection', (ws) => {
  if (getLatestSnapshot().count > 0) {
    try {
      ws.send(getLatestSnapshotJson());
    } catch {}
  }
});

const intervals = [];
let shuttingDown = false;

function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[Server] Received ${signal}, shutting down cleanly...`);

  for (const id of intervals) clearInterval(id);
  closeAllSseClients();

  for (const client of wss.clients) {
    try {
      client.close(1001, 'Server shutting down');
    } catch {}
  }
  wss.close();

  server.close(() => {
    closeDatabase();
    console.log('[Server] Shutdown complete.');
    process.exit(0);
  });

  // Fallback exit if open sockets linger
  setTimeout(() => {
    closeDatabase();
    process.exit(0);
  }, 4000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

async function start() {
  initDatabase();

  server.listen(PORT, () => {
    console.log(`[Server] BetterDPMB listening on http://localhost:${PORT}`);
  });

  try {
    await loadStaticGtfs();
  } catch (err) {
    gtfsState.gtfsError = err.message;
    console.error(`[GTFS] Initial static GTFS load failed: ${err.message}`);
  }

  await Promise.all([pollRealtimeFeed(), fetchDpmbDisruptions()]);

  intervals.push(setInterval(pollRealtimeFeed, POLL_INTERVAL_MS));
  intervals.push(setInterval(fetchDpmbDisruptions, 3 * 60 * 1000));
  intervals.push(setInterval(() => pruneOldSamples(), 6 * 60 * 60 * 1000));
  intervals.push(
    setInterval(() => {
      loadStaticGtfs().catch((err) => {
        gtfsState.gtfsError = err.message;
        console.error(`[GTFS] Scheduled refresh failed: ${err.message}`);
      });
    }, CACHE_MAX_AGE_MS)
  );
}

start();
