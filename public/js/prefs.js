const PREFS_KEY = 'betterdpmb_prefs_v1';

const DEFAULT_PREFS = {
  theme: 'dpmb',
  basemap: 'voyager',
  showRails: true,
  showStops: true,
  snapEnabled: true,
  showHeatmap: false,
  showDisruptions: true,
  statsMode: 'tram'
};

export function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
    }
    const legacyTheme = localStorage.getItem('betterdpmb_theme');
    if (legacyTheme) {
      return { ...DEFAULT_PREFS, theme: legacyTheme };
    }
  } catch {}
  return { ...DEFAULT_PREFS };
}

export function savePrefs(partial) {
  try {
    const merged = { ...loadPrefs(), ...partial };
    localStorage.setItem(PREFS_KEY, JSON.stringify(merged));
    if (partial.theme) localStorage.setItem('betterdpmb_theme', partial.theme);
  } catch {}
}

export function readUrlDeepLink() {
  try {
    const params = new URLSearchParams(window.location.search);
    return {
      vehicle: params.get('vehicle') || null,
      stop: params.get('stop') || null
    };
  } catch {
    return { vehicle: null, stop: null };
  }
}

export function updateUrlDeepLink({ vehicle, stop }) {
  try {
    const url = new URL(window.location.href);
    if (vehicle !== undefined) {
      if (vehicle) url.searchParams.set('vehicle', vehicle);
      else url.searchParams.delete('vehicle');
    }
    if (stop !== undefined) {
      if (stop) url.searchParams.set('stop', stop);
      else url.searchParams.delete('stop');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {}
}
