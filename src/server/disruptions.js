const fs = require('fs');
const { DPMB_ZMENY_URL, DPMB_ZMENY_CACHE_PATH } = require('./config');
const { normalizeFold } = require('./geo');
const { gtfsState } = require('./gtfs');
const fleetData = require('./fleet.json');

const DISRUPTION_LANDMARKS = fleetData.disruptionLandmarks || [];

let disruptionsState = {
  updatedAt: null,
  counts: { emergency: 0, pastEmergency: 0, planned: 0, total: 0 },
  emergency: [],
  pastEmergency: [],
  planned: [],
  all: []
};

function stripHtmlClean(str) {
  return String(str || '')
    .replace(/<article\b[^>]*class="media[\s\S]*?<\/article>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&times;/g, '×')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasWholePhrase(text, phrase) {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(text);
}

function geocodeDisruptionText(title, description, stopCandidatesOverride = null) {
  const normTitle = normalizeFold(title);
  const normAll = `${normTitle} ${normalizeFold(description)}`;
  const stopCandidates = stopCandidatesOverride || gtfsState.sortedBrnoStopCandidates || [];

  for (const c of stopCandidates) {
    if (hasWholePhrase(normTitle, c.folded)) {
      return { lon: c.stop.lon, lat: c.stop.lat, locationName: c.stop.name, stopId: c.stop.baseId };
    }
  }
  for (const lm of DISRUPTION_LANDMARKS) {
    if (normTitle.includes(lm.key)) {
      return { lon: lm.lon, lat: lm.lat, locationName: lm.name, stopId: null };
    }
  }
  for (const c of stopCandidates) {
    if (hasWholePhrase(normAll, c.folded)) {
      return { lon: c.stop.lon, lat: c.stop.lat, locationName: c.stop.name, stopId: c.stop.baseId };
    }
  }
  for (const lm of DISRUPTION_LANDMARKS) {
    if (normAll.includes(lm.key)) {
      return { lon: lm.lon, lat: lm.lat, locationName: lm.name, stopId: null };
    }
  }
  return { lon: 16.6085, lat: 49.1951, locationName: 'Brno – střed', stopId: null };
}

function parseDpmbDisruptionsHtml(html, nowMs = Date.now(), stopCandidatesOverride = null) {
  const articles = [...String(html || '').matchAll(/<article\b[^>]*class="([^"]*)"[^>]*>([\s\S]*?)<\/article>/gi)];
  const emergency = [];
  const planned = [];
  const seenUrls = new Set();

  for (const [, cls, rawInner] of articles) {
    const inner = rawInner.replace(/<article\b[^>]*class="media[\s\S]*?<\/article>/gi, '');
    const titleMatch = inner.match(/<h3[^>]*>[\s\S]*?<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!titleMatch) continue;

    const urlPath = titleMatch[1];
    if (seenUrls.has(urlPath)) continue;

    const labelMatch = inner.match(/<div class="label">([\s\S]*?)<span>/i);
    const rawLabel = stripHtmlClean(labelMatch ? labelMatch[1] : '');
    const isEmergency = cls.includes('node--type-event') || /mimořádn/i.test(rawLabel);
    const isPlanned = cls.includes('node--type-vyluka') || /plánovan/i.test(rawLabel);
    if (!isEmergency && !isPlanned) continue;

    seenUrls.add(urlPath);
    const title = stripHtmlClean(titleMatch[2]);
    const odMatch = inner.match(/field--name-field-platnost-od[\s\S]*?<time[^>]*datetime="([^"]*)"[^>]*>([\s\S]*?)<\/time>/i);
    const doMatch = inner.match(/field--name-field-platnost-do[\s\S]*?<time[^>]*datetime="([^"]*)"[^>]*>([\s\S]*?)<\/time>/i);
    const lineMatches = [...inner.matchAll(/vocabulary-linky[^>]*>[\s\S]*?field--name-name[^>]*>([\s\S]*?)<\/div>/gi)];

    const bodyIdx = inner.indexOf('field--name-body');
    const bodyChunk = bodyIdx !== -1 ? inner.slice(bodyIdx) : '';
    const paragraphs = [...bodyChunk.matchAll(/<(?:p|li)[^>]*>([\s\S]*?)<\/(?:p|li)>/gi)]
      .map((m) => stripHtmlClean(m[1]))
      .filter(Boolean);
    const description = (paragraphs.length > 0 ? paragraphs.join(' • ') : stripHtmlClean(bodyChunk)).slice(0, 460);

    const fromIso = odMatch ? odMatch[1] : null;
    const toIso = doMatch ? doMatch[1] : null;
    const fromMs = fromIso ? Date.parse(fromIso) : NaN;
    const toMs = toIso ? Date.parse(toIso) : NaN;
    const isPast = Number.isFinite(toMs) && toMs <= nowMs;
    const isActive = !isPast && (!Number.isFinite(fromMs) || fromMs <= nowMs);

    const geo = geocodeDisruptionText(title, description, stopCandidatesOverride);
    let category = 'planned';
    let categoryLabel = 'Plánovaná výluka';
    if (isEmergency) {
      category = isPast ? 'past_emergency' : 'emergency';
      categoryLabel = isPast ? 'Již proběhlo (ukončeno)' : 'Mimořádná událost';
    } else if (isPast) {
      category = 'past_planned';
      categoryLabel = 'Ukončená výluka';
    }

    const item = {
      id: `${isEmergency ? 'emg' : 'pln'}_${urlPath.replace(/[^a-z0-9]/gi, '_')}`,
      category,
      categoryLabel,
      isActive,
      isPast,
      title,
      url: urlPath.startsWith('http') ? urlPath : `https://www.dpmb.cz${urlPath}`,
      fromIso,
      fromText: odMatch ? stripHtmlClean(odMatch[2]) : '',
      toIso,
      toText: doMatch ? stripHtmlClean(doMatch[2]) : '',
      lines: lineMatches.map((m) => stripHtmlClean(m[1])).filter(Boolean),
      description,
      lon: geo.lon,
      lat: geo.lat,
      locationName: geo.locationName,
      stopId: geo.stopId
    };

    if (isEmergency) emergency.push(item);
    else if (!isPast) planned.push(item);
  }

  const activeEmergency = emergency.filter((e) => !e.isPast && e.isActive);
  const pastEmergency = emergency.filter((e) => e.isPast);

  return {
    updatedAt: nowMs,
    counts: {
      emergency: activeEmergency.length,
      pastEmergency: pastEmergency.length,
      planned: planned.length,
      total: activeEmergency.length + planned.length
    },
    emergency: activeEmergency,
    pastEmergency,
    planned,
    all: [...activeEmergency, ...planned]
  };
}

async function fetchDpmbDisruptions() {
  try {
    let html = '';
    try {
      const res = await fetch(DPMB_ZMENY_URL, {
        headers: { 'User-Agent': 'Mozilla/5.0 BetterDPMB/1.0' },
        signal: AbortSignal.timeout(12000)
      });
      if (res.ok) {
        html = await res.text();
        await fs.promises.writeFile(DPMB_ZMENY_CACHE_PATH, html);
      }
    } catch (err) {
      if (fs.existsSync(DPMB_ZMENY_CACHE_PATH)) {
        html = await fs.promises.readFile(DPMB_ZMENY_CACHE_PATH, 'utf8');
      } else {
        throw err;
      }
    }

    if (html) {
      disruptionsState = parseDpmbDisruptionsHtml(html);
      console.log(
        `[Disruptions] Loaded from dpmb.cz: ${disruptionsState.counts.emergency} emergency, ${disruptionsState.counts.planned} planned`
      );
    }
  } catch (err) {
    console.warn(`[Disruptions] Could not fetch dpmb.cz/zmeny-v-doprave: ${err.message}`);
  }
}

module.exports = {
  DISRUPTION_LANDMARKS,
  stripHtmlClean,
  hasWholePhrase,
  geocodeDisruptionText,
  parseDpmbDisruptionsHtml,
  fetchDpmbDisruptions,
  getDisruptionsState: () => disruptionsState
};
