import { FALLBACK_OMM_CATALOG } from '../data/fallbackSatellites';
import type { OmmRecord, RawAircraftRecord } from '../types/sky';
import { mergeCelesTrakGroups, normalizeTleApiRecords } from '../utils/feedNormalizers';

const API_BASE = (import.meta.env.VITE_API_BASE ?? '').trim().replace(/\/+$/, '');
const SAT_STORAGE_KEY = 'overhead:sat-cache:v1';
const SAT_STORAGE_TTL_MS = 60 * 60 * 1000;
const ADSB_STORAGE_TTL_MS = 12 * 1000;

export function apiUrl(path: string): string {
  if (API_BASE) {
    return `${API_BASE}${path}`;
  }
  return path.replace(/^\//, '');
}

let cachedHasBackend: boolean | null = API_BASE ? true : null;
let inFlightBackendCheck: Promise<boolean> | null = null;

export async function detectApiBackend(): Promise<boolean> {
  if (cachedHasBackend !== null) {
    return cachedHasBackend;
  }
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    cachedHasBackend = false;
    return false;
  }
  if (inFlightBackendCheck) {
    return inFlightBackendCheck;
  }

  inFlightBackendCheck = (async () => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(apiUrl('/api/health'), {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (res.ok && contentType.includes('application/json')) {
        const body = (await res.json()) as { ok?: boolean };
        cachedHasBackend = Boolean(body?.ok);
        return cachedHasBackend;
      }
      // Explicit 404 or HTML fallback -> static host
      cachedHasBackend = false;
      return false;
    } catch {
      // Transient timeout during server cold start — do not lock cachedHasBackend=false permanently
      return false;
    } finally {
      window.clearTimeout(timer);
      inFlightBackendCheck = null;
    }
  })();

  return inFlightBackendCheck;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 9500): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

export interface SatellitesFeedResult {
  source: 'celestrak' | 'tle-api' | 'catalog';
  fetchedAt: number;
  satellites: OmmRecord[];
}

function readCachedSatellites(): SatellitesFeedResult | null {
  try {
    const raw = window.localStorage.getItem(SAT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SatellitesFeedResult;
    if (
      parsed &&
      (parsed.source === 'celestrak' || parsed.source === 'tle-api') &&
      Array.isArray(parsed.satellites) &&
      parsed.satellites.length >= 160 &&
      Date.now() - parsed.fetchedAt < SAT_STORAGE_TTL_MS
    ) {
      return parsed;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeCachedSatellites(result: SatellitesFeedResult) {
  if (result.source === 'catalog' || result.satellites.length < 160) return;
  try {
    window.localStorage.setItem(SAT_STORAGE_KEY, JSON.stringify(result));
  } catch {
    // Ignore quota errors
  }
}

async function fetchTleMirrorBatchClient(url: string, catHint?: string): Promise<OmmRecord[] | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const json = await fetchJsonWithTimeout(url, 8500);
      return normalizeTleApiRecords(json, catHint);
    } catch {
      if (attempt === 0) {
        await new Promise((r) => window.setTimeout(r, 250));
      }
    }
  }
  return null;
}

async function fetchTleMirrorClient(): Promise<SatellitesFeedResult | null> {
  try {
    const [p1, gps] = await Promise.all([
      fetchTleMirrorBatchClient(
        'https://tle.ivanstanojevic.me/api/tle/?page=1&page-size=100&sort=popularity&sort-dir=desc',
      ),
      fetchTleMirrorBatchClient('https://tle.ivanstanojevic.me/api/tle/?search=GPS&page-size=50', 'Navigation'),
    ]);

    await new Promise((r) => window.setTimeout(r, 120));

    const [p2, starlink] = await Promise.all([
      fetchTleMirrorBatchClient(
        'https://tle.ivanstanojevic.me/api/tle/?page=2&page-size=100&sort=popularity&sort-dir=desc',
      ),
      fetchTleMirrorBatchClient(
        'https://tle.ivanstanojevic.me/api/tle/?search=STARLINK&page-size=50',
        'Communications',
      ),
    ]);

    const merged = mergeCelesTrakGroups(
      [
        { rows: p1, limit: 100 },
        { rows: p2, limit: 90 },
        { rows: gps, defaultCategory: 'Navigation', limit: 40 },
        { rows: starlink, defaultCategory: 'Communications', limit: 40 },
      ],
      FALLBACK_OMM_CATALOG,
      240,
    );

    if (merged) {
      return {
        source: 'tle-api',
        fetchedAt: Date.now(),
        satellites: merged,
      };
    }
  } catch {
    // Ignore mirror error
  }
  return null;
}

export async function fetchSatellitesClient(): Promise<SatellitesFeedResult> {
  const cached = readCachedSatellites();
  if (cached) {
    return cached;
  }

  const hasBackend = await detectApiBackend();

  if (hasBackend) {
    try {
      const data = (await fetchJsonWithTimeout(apiUrl('/api/satellites'), 12000)) as {
        source?: 'celestrak' | 'tle-api' | 'catalog';
        fetchedAt?: number;
        satellites?: OmmRecord[];
      };
      if (Array.isArray(data?.satellites) && data.satellites.length > 0) {
        const res: SatellitesFeedResult = {
          source: data.source ?? 'catalog',
          fetchedAt: data.fetchedAt ?? Date.now(),
          satellites: data.satellites,
        };
        writeCachedSatellites(res);
        return res;
      }
    } catch {
      // Fall through to CORS-enabled open-source TLE mirror
    }
  }

  // CORS-enabled open-source NORAD TLE API (works on static GitHub Pages & if CelesTrak 403s)
  const mirrorRes = await fetchTleMirrorClient();
  if (mirrorRes) {
    writeCachedSatellites(mirrorRes);
    return mirrorRes;
  }

  // Secondary direct CelesTrak fetch on static GitHub Pages
  if (!hasBackend) {
    try {
      const [stationsRes, gpsRes, weatherRes, visualRes] = await Promise.allSettled([
        fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json', 8500),
        fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=gps-ops&FORMAT=json', 8500),
        fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=json', 8500),
        fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=json', 8500),
      ]);

      const merged = mergeCelesTrakGroups(
        [
          {
            rows: stationsRes.status === 'fulfilled' ? (stationsRes.value as OmmRecord[]) : null,
            defaultCategory: 'Space Station',
            limit: 40,
          },
          {
            rows: gpsRes.status === 'fulfilled' ? (gpsRes.value as OmmRecord[]) : null,
            defaultCategory: 'Navigation',
            limit: 40,
          },
          {
            rows: weatherRes.status === 'fulfilled' ? (weatherRes.value as OmmRecord[]) : null,
            defaultCategory: 'Weather',
            limit: 40,
          },
          {
            rows: visualRes.status === 'fulfilled' ? (visualRes.value as OmmRecord[]) : null,
            limit: 100,
          },
        ],
        FALLBACK_OMM_CATALOG,
        240,
      );

      if (merged) {
        const res: SatellitesFeedResult = {
          source: 'celestrak',
          fetchedAt: Date.now(),
          satellites: merged,
        };
        writeCachedSatellites(res);
        return res;
      }
    } catch {
      // Fall back to curated NORAD catalog below
    }
  }

  return {
    source: 'catalog',
    fetchedAt: Date.now(),
    satellites: FALLBACK_OMM_CATALOG,
  };
}

export interface AdsbFeedResult {
  source: 'adsb.lol' | 'adsb.fi' | 'opensky' | 'unavailable';
  fetchedAt: number;
  aircraft: RawAircraftRecord[];
  error?: string;
}

const adsbMemoryCache = new Map<string, { expiresAt: number; result: AdsbFeedResult }>();

export async function fetchAdsbClient(lat: number, lon: number, distNm = 160): Promise<AdsbFeedResult> {
  const clampedDist = Math.min(250, Math.max(1, Math.round(distNm)));
  const cacheKey = `${lat.toFixed(2)}:${lon.toFixed(2)}:${clampedDist}`;
  const now = Date.now();
  const cached = adsbMemoryCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }

  const hasBackend = await detectApiBackend();

  if (hasBackend) {
    try {
      const url = apiUrl(`/api/adsb?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&dist=${clampedDist}`);
      const data = (await fetchJsonWithTimeout(url, 11000)) as AdsbFeedResult;
      if (data && Array.isArray(data.aircraft)) {
        const result: AdsbFeedResult = {
          source: data.source ?? 'unavailable',
          fetchedAt: data.fetchedAt ?? Date.now(),
          aircraft: data.aircraft,
          error: data.error,
        };
        if (result.source !== 'unavailable') {
          adsbMemoryCache.set(cacheKey, { expiresAt: Date.now() + ADSB_STORAGE_TTL_MS, result });
        }
        return result;
      }
    } catch (err) {
      return {
        source: 'unavailable',
        fetchedAt: Date.now(),
        aircraft: [],
        error: err instanceof Error ? err.message : 'Unable to reach ADS-B proxy',
      };
    }
  }

  // Free direct browser fallback for static GitHub Pages (no proxy/worker required)
  const providers: Array<{ source: 'adsb.lol' | 'adsb.fi'; url: string }> = [
    {
      source: 'adsb.lol',
      url: `https://api.adsb.lol/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${clampedDist}`,
    },
    {
      source: 'adsb.fi',
      url: `https://api.airplanes.live/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${clampedDist}`,
    },
  ];

  let lastError = 'Live ADS-B feed unavailable';
  for (const provider of providers) {
    try {
      const json = (await fetchJsonWithTimeout(provider.url, 9500)) as {
        ac?: RawAircraftRecord[];
        aircraft?: RawAircraftRecord[];
      };
      const rows = Array.isArray(json?.ac) ? json.ac : Array.isArray(json?.aircraft) ? json.aircraft : null;
      if (rows) {
        const result: AdsbFeedResult = {
          source: provider.source,
          fetchedAt: Date.now(),
          aircraft: rows,
        };
        adsbMemoryCache.set(cacheKey, { expiresAt: Date.now() + ADSB_STORAGE_TTL_MS, result });
        return result;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
    }
  }

  return {
    source: 'unavailable',
    fetchedAt: Date.now(),
    aircraft: [],
    error: lastError,
  };
}
