const { GoogleGenAI } = require('@google/genai');
const {
  GEMINI_MODEL,
  AI_RATE_LIMIT_MAX,
  AI_RATE_LIMIT_WINDOW_MS,
  AI_MAX_MESSAGE_LEN
} = require('./config');
const { isReady: isDbReady, getAiStopStatsRows } = require('./db');
const { getLatestSnapshot } = require('./realtime');
const { getDisruptionsState } = require('./disruptions');
const { buildTripTimetable, buildStopDetail, findStopByQuery } = require('./stopQueries');

const AI_SYSTEM_INSTRUCTION = [
  'Jsi AI Dispečer pro aplikaci BetterDPMB (živá mapa brněnské MHD – DPMB a IDS JMK).',
  'Máš k dispozici nástroje pro čtení aktuální polohy vozidel, zpoždění, mimořádných událostí (dpmb.cz), živých odjezdů ze zastávek (ELP), jízdních řádů spojů a historických statistik zastávek z SQLite databáze.',
  'Vždy používej nástroje, když se uživatel ptá na aktuální provoz, linky, konkrétní vozy, zpoždění, zastávky, odjezdy nebo výluky. Nikdy si data nevymýšlej.',
  'Odpovídej stručně, přehledně a věcně (výchozí jazyk je čeština, pokud uživatel nepíše jinak).',
  'Uváděj konkrétní čísla linek, evidenční čísla vozů (ev. č.), názvy zastávek a zpoždění v minutách/sekundách.',
  'Formátuj odpovědi čistým Markdownem (krátké odrážky, tučné zvýraznění linek a zastávek).'
].join(' ');

const AI_TOOLS = [
  {
    type: 'function',
    name: 'get_live_network_summary',
    description:
      'Vrátí aktuální souhrn provozu MHD v Brně: počet aktivních vozidel podle typu, průměrné zpoždění a seznam nejvíce zpožděných vozidel.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    type: 'function',
    name: 'find_vehicles',
    description:
      'Vyhledá aktivní vozidla podle čísla linky, typu dopravy, evidenčního čísla nebo názvu zastávky/cíle.',
    parameters: {
      type: 'object',
      properties: {
        lineName: { type: 'string', description: 'Číslo nebo označení linky, např. "1", "12", "N90".' },
        vehicleType: { type: 'string', enum: ['tram', 'trolleybus', 'bus', 'train'], description: 'Typ vozidla.' },
        vehicleLabel: { type: 'string', description: 'Evidenční číslo vozu nebo jeho část, např. "1072".' },
        stopQuery: { type: 'string', description: 'Část názvu aktuální zastávky nebo cílové stanice.' }
      }
    }
  },
  {
    type: 'function',
    name: 'get_disruptions',
    description: 'Vrátí aktuální mimořádné události a plánované výluky z webu dpmb.cz.',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['all', 'emergency', 'planned'], description: 'Kategorie výluk (výchozí all).' },
        lineName: { type: 'string', description: 'Volitelný filtr na číslo linky.' }
      }
    }
  },
  {
    type: 'function',
    name: 'get_stop_delay_stats',
    description:
      'Vrátí statistiky naměřených zpoždění zastávek z SQLite databáze (nejhorší zastávky nebo filtr podle názvu).',
    parameters: {
      type: 'object',
      properties: {
        stopQuery: { type: 'string', description: 'Volitelný název zastávky nebo linky.' },
        limit: { type: 'integer', description: 'Maximální počet zastávek (výchozí 10).' }
      }
    }
  },
  {
    type: 'function',
    name: 'get_stop_departures',
    description:
      'Vrátí živou tabuli nejbližších odjezdů (ELP), přestupní vazby a statistiku zpoždění pro zadanou zastávku (např. "Česká", "Hlavní nádraží").',
    parameters: {
      type: 'object',
      properties: {
        stopQuery: { type: 'string', description: 'Název nebo ID zastávky.' }
      },
      required: ['stopQuery']
    }
  },
  {
    type: 'function',
    name: 'get_trip_timetable',
    description: 'Vrátí seznam zastávek, plánované a odhadované časy příjezdu pro konkrétní tripId spoje.',
    parameters: {
      type: 'object',
      properties: {
        tripId: { type: 'string', description: 'Identifikátor spoje (tripId) získaný např. z find_vehicles.' }
      },
      required: ['tripId']
    }
  }
];

let cachedClient = null;
let cachedApiKey = '';

function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

// In-memory sliding-window rate limiter by IP
const ipRequests = new Map();
function checkRateLimit(ip) {
  const now = Date.now();
  const windowStart = now - AI_RATE_LIMIT_WINDOW_MS;
  let stamps = ipRequests.get(ip) || [];
  stamps = stamps.filter((ts) => ts > windowStart);
  if (stamps.length >= AI_RATE_LIMIT_MAX) {
    ipRequests.set(ip, stamps);
    const retryAfterSec = Math.max(1, Math.ceil((stamps[0] + AI_RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  stamps.push(now);
  ipRequests.set(ip, stamps);
  if (ipRequests.size > 5000) {
    for (const [k, arr] of ipRequests.entries()) {
      if (arr.length === 0 || arr[arr.length - 1] <= windowStart) ipRequests.delete(k);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

function summarizeVehicle(v) {
  return {
    id: v.id,
    tripId: v.tripId || null,
    lineName: v.lineName,
    vehicleType: v.vehicleType,
    headsign: v.headsign,
    evNumber: v.displayLabel,
    model: v.model,
    shortModel: v.shortModel,
    delaySec: v.delay ?? 0,
    delayMin: v.delay != null ? Math.round((v.delay / 60) * 10) / 10 : null,
    currentStopName: v.currentStopName || null,
    originStopName: v.originStopName || null,
    tripProgressPct: v.tripProgressPct ?? null,
    lowFloor: Boolean(v.lowFloor),
    cardPay: Boolean(v.cardPay),
    bikesAllowed: Boolean(v.bikesAllowed),
    speedKmh: v.speed != null ? Math.round(v.speed * 3.6) : null
  };
}

function executeAiTool(name, args = {}) {
  const latestSnapshot = getLatestSnapshot();
  const disruptionsState = getDisruptionsState();
  const vehicles = latestSnapshot?.vehicles || [];

  if (name === 'get_live_network_summary') {
    const byType = { tram: 0, trolleybus: 0, bus: 0, train: 0 };
    let delaySum = 0;
    let delayCount = 0;
    let delayedOver3Min = 0;

    for (const v of vehicles) {
      if (byType[v.vehicleType] !== undefined) byType[v.vehicleType] += 1;
      if (typeof v.delay === 'number') {
        delaySum += v.delay;
        delayCount += 1;
        if (v.delay >= 180) delayedOver3Min += 1;
      }
    }

    const topDelayed = [...vehicles]
      .filter((v) => typeof v.delay === 'number' && v.delay > 0)
      .sort((a, b) => (b.delay || 0) - (a.delay || 0))
      .slice(0, 8)
      .map(summarizeVehicle);

    return {
      timestampIso: new Date(latestSnapshot.timestamp || Date.now()).toISOString(),
      totalVehicles: vehicles.length,
      byType,
      avgDelaySec: delayCount > 0 ? Math.round(delaySum / delayCount) : 0,
      delayedOver3Min,
      activeEmergenciesCount: (disruptionsState.emergency || []).length,
      plannedClosuresCount: (disruptionsState.planned || []).length,
      topDelayed
    };
  }

  if (name === 'find_vehicles') {
    const lineFilter = String(args.lineName || '').trim().toLowerCase();
    const typeFilter = String(args.vehicleType || '').trim().toLowerCase();
    const labelFilter = String(args.vehicleLabel || '').trim().toLowerCase();
    const stopFilter = String(args.stopQuery || '').trim().toLowerCase();

    const matches = vehicles
      .filter((v) => {
        if (lineFilter && String(v.lineName || '').toLowerCase() !== lineFilter) return false;
        if (typeFilter && String(v.vehicleType || '').toLowerCase() !== typeFilter) return false;
        if (labelFilter && !String(v.displayLabel || '').toLowerCase().includes(labelFilter)) return false;
        if (stopFilter) {
          const stop = String(v.currentStopName || '').toLowerCase();
          const head = String(v.headsign || '').toLowerCase();
          if (!stop.includes(stopFilter) && !head.includes(stopFilter)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.delay || 0) - (a.delay || 0));

    return {
      totalMatched: matches.length,
      vehicles: matches.slice(0, 15).map(summarizeVehicle)
    };
  }

  if (name === 'get_disruptions') {
    const category = String(args.category || 'all').toLowerCase();
    const lineFilter = String(args.lineName || '').trim().toLowerCase();
    let items = [];
    if (category === 'all' || category === 'emergency') {
      items.push(...(disruptionsState.emergency || []));
    }
    if (category === 'all' || category === 'planned') {
      items.push(...(disruptionsState.planned || []));
    }
    if (lineFilter) {
      items = items.filter(
        (d) =>
          (d.lines || []).some((l) => String(l).toLowerCase() === lineFilter) ||
          String(d.title || '').toLowerCase().includes(lineFilter)
      );
    }
    return {
      total: items.length,
      disruptions: items.slice(0, 12).map((d) => ({
        title: d.title,
        category: d.category,
        categoryLabel: d.categoryLabel,
        lines: d.lines || [],
        validText: d.fromText ? `${d.fromText}${d.toText ? ` → ${d.toText}` : ''}` : null,
        locationName: d.locationName || null,
        summary: (d.description || '').slice(0, 320),
        url: d.url
      }))
    };
  }

  if (name === 'get_stop_delay_stats') {
    if (!isDbReady()) return { error: 'Statistická databáze není inicializována.' };
    const stopFilter = String(args.stopQuery || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 25);
    const rows = getAiStopStatsRows();

    const filtered = stopFilter
      ? rows.filter(
          (r) =>
            String(r.stop_name || '').toLowerCase().includes(stopFilter) ||
            String(r.line_name || '').toLowerCase().includes(stopFilter)
        )
      : rows;

    return {
      totalRows: filtered.length,
      stops: filtered.slice(0, limit).map((r) => ({
        stopName: r.stop_name,
        lineName: r.line_name,
        vehicleType: r.vehicle_type,
        sampleCount: r.sample_count,
        avgDelaySec: Math.round(r.avg_delay_sec),
        maxDelaySec: r.max_delay_sec
      }))
    };
  }

  if (name === 'get_stop_departures') {
    const stopQuery = String(args.stopQuery || '').trim();
    if (!stopQuery) return { error: 'Chybí parametr stopQuery.' };
    const stop = findStopByQuery(stopQuery);
    if (!stop) return { error: `Zastávka "${stopQuery}" nebyla nalezena v GTFS.` };
    const detail = buildStopDetail(stop.baseId);
    return {
      stopId: detail.stopId,
      stopName: detail.stopName,
      zone: detail.zone,
      overallAvgDelaySec: detail.overallAvgDelaySec,
      totalSamples: detail.totalSamples,
      approachingVehicles: detail.approachingVehicles.slice(0, 10),
      transfers: detail.transfers.slice(0, 6)
    };
  }

  if (name === 'get_trip_timetable') {
    const tripId = String(args.tripId || '').trim();
    if (!tripId) return { error: 'Chybí parametr tripId.' };
    const tt = buildTripTimetable(tripId);
    if (!tt) return { error: `Jízdní řád pro spoj ${tripId} nebyl nalezen.` };
    return {
      tripId: tt.tripId,
      lineName: tt.lineName,
      headsign: tt.headsign,
      delaySec: tt.delaySec,
      stopsCount: tt.stops.length,
      stops: tt.stops.map((s) => ({
        stopName: s.stopName,
        scheduledTime: s.scheduledTime,
        estimatedTime: s.estimatedTime,
        isCurrent: s.isCurrent
      }))
    };
  }

  return { error: `Neznámý nástroj: ${name}` };
}

async function handleAiChat(req, res) {
  const client = getGeminiClient();
  if (!client) {
    return res.status(503).json({
      code: 'NO_API_KEY',
      error: 'GEMINI_API_KEY není nastaven v prostředí serveru.'
    });
  }

  const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
  const rl = checkRateLimit(clientIp);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    return res.status(429).json({
      code: 'RATE_LIMITED',
      error: `Příliš mnoho dotazů na AI Dispečera. Zkuste to znovu za ${rl.retryAfterSec} s.`
    });
  }

  const message = String(req.body?.message || '').trim();
  const previousInteractionId = req.body?.previousInteractionId
    ? String(req.body.previousInteractionId).slice(0, 128)
    : undefined;
  const selectedVehicleId = req.body?.selectedVehicleId
    ? String(req.body.selectedVehicleId).slice(0, 128)
    : null;

  if (!message) {
    return res.status(400).json({ error: 'Zpráva nesmí být prázdná.' });
  }
  if (message.length > AI_MAX_MESSAGE_LEN) {
    return res.status(400).json({
      error: `Zpráva je příliš dlouhá (maximum je ${AI_MAX_MESSAGE_LEN} znaků).`
    });
  }

  let promptInput = message;
  if (selectedVehicleId) {
    const selectedV = (getLatestSnapshot()?.vehicles || []).find((v) => v.id === selectedVehicleId);
    if (selectedV) {
      promptInput = `[Aktuálně vybraný vůz na mapě: ${JSON.stringify(summarizeVehicle(selectedV))}]\n\n${message}`;
    }
  }

  try {
    const toolsUsed = [];
    let interaction = await client.interactions.create({
      model: GEMINI_MODEL,
      input: promptInput,
      system_instruction: AI_SYSTEM_INSTRUCTION,
      tools: AI_TOOLS,
      ...(previousInteractionId ? { previous_interaction_id: previousInteractionId } : {})
    });

    for (let round = 0; round < 5; round++) {
      const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
      const toolCalls = steps.filter((s) => s.type === 'function_call');
      if (toolCalls.length === 0) break;

      const functionResults = toolCalls.map((call) => {
        toolsUsed.push(call.name);
        let result;
        try {
          result = executeAiTool(call.name, call.arguments || {});
        } catch (toolErr) {
          result = { error: toolErr.message };
        }
        return {
          type: 'function_result',
          call_id: call.id,
          name: call.name,
          result: JSON.stringify(result)
        };
      });

      interaction = await client.interactions.create({
        model: GEMINI_MODEL,
        input: functionResults,
        previous_interaction_id: interaction.id,
        system_instruction: AI_SYSTEM_INSTRUCTION,
        tools: AI_TOOLS
      });
    }

    return res.json({
      reply: interaction.output_text || 'Omlouvám se, nepodařilo se vygenerovat odpověď.',
      interactionId: interaction.id,
      model: GEMINI_MODEL,
      toolsUsed: [...new Set(toolsUsed)]
    });
  } catch (err) {
    console.error(`[Gemini AI] Chat error: ${err.message}`);
    return res.status(500).json({
      error: err.message || 'Chyba při komunikaci s Gemini API.'
    });
  }
}

module.exports = {
  AI_TOOLS,
  summarizeVehicle,
  executeAiTool,
  handleAiChat
};
