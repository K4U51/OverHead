import { FALLBACK_OMM_CATALOG } from '../data/fallbackSatellites';
import type { AdsbFeedSource, OmmRecord, RawAircraftRecord, SatFeedSource } from '../types/sky';
import {
  computeBoundingBox,
  mergeCelesTrakGroups,
  normalizeAdsbLolRecords,
  normalizeOpenSkyStates,
  normalizeTleApiRecords,
} from '../utils/feedNormalizers';

export interface SatelliteFeedResponse {
  source: SatFeedSource;
  fetchedAt: number;
  satellites: OmmRecord[];
}

export interface AdsbFeedResponse {
  source: Exclude<AdsbFeedSource, 'loading'>;
  fetchedAt: number;
  aircraft: RawAircraftRecord[];
  error?: string;
}

const API_BASE = String(import.meta.env.VITE_API_BASE ?? '')
  .trim()
  .replace(/\/+$/, '');

const SAT_LIVE_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const SAT_FALLBACK_CACHE_TTL_MS = 30 * 1000;
const ADSB_CACHE_TTL_MS = 10 * 1000;

let satCache: SatelliteFeedResponse | null = null;
let celestrakBlockedUntil = 0;
const adsbCache = new Map<string, AdsbFeedResponse>();

function buildApiUrl(routePath: string): string {
  const cleanPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return API_BASE ? `${API_BASE}${cleanPath}` : cleanPath;
}

function shouldTryBackendApi(): boolean {
  if (API_BASE) return true;
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

async function fetchWithTimeout(url: string, timeoutMs = 6500): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

async function fetchTleBatch(url: string, catHint?: string): Promise<OmmRecord[] | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(url, 6500);
      if (res.ok) {
        const json = await res.json();
        return normalizeTleApiRecords(json, catHint);
      }
      if (res.status !== 429 && res.status < 500) {
        return null;
      }
    } catch {
      // Retry once on transient timeout/network error
    }
    if (attempt === 0) {
      await sleepMs(250);
    }
  }
  return null;
}

async function loadSatellitesFromTleMirror(): Promise<OmmRecord[] | null> {
  const [p1, gps] = await Promise.all([
    fetchTleBatch('https://tle.ivanstanojevic.me/api/tle/?page=1&page-size=100&sort=popularity&sort-dir=desc'),
    fetchTleBatch('https://tle.ivanstanojevic.me/api/tle/?search=GPS&page-size=50', 'Navigation'),
  ]);

  await sleepMs(120);

  const [p2, starlink] = await Promise.all([
    fetchTleBatch('https://tle.ivanstanojevic.me/api/tle/?page=2&page-size=100&sort=popularity&sort-dir=desc'),
    fetchTleBatch('https://tle.ivanstanojevic.me/api/tle/?search=STARLINK&page-size=50', 'Communications'),
  ]);

  return mergeCelesTrakGroups(
    [
      { rows: p1, limit: 100 },
      { rows: p2, limit: 90 },
      { rows: gps, defaultCategory: 'Navigation', limit: 40 },
      { rows: starlink, defaultCategory: 'Communications', limit: 40 },
    ],
    FALLBACK_OMM_CATALOG,
    240,
  );
}

async function loadSatellitesDirect(): Promise<SatelliteFeedResponse> {
  const now = Date.now();
  if (satCache) {
    const ttl =
      satCache.source === 'catalog' || satCache.satellites.length < 180
        ? SAT_FALLBACK_CACHE_TTL_MS
        : SAT_LIVE_CACHE_TTL_MS;
    if (now - satCache.fetchedAt < ttl) {
      return satCache;
    }
  }

  if (now >= celestrakBlockedUntil) {
    try {
      const [stationsRes, gpsRes, weatherRes, visualRes] = await Promise.allSettled([
        fetchWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json', 5500),
        fetchWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=gps-ops&FORMAT=json', 5500),
        fetchWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=json', 5500),
        fetchWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=json', 5500),
      ]);

      const readRows = async (res: PromiseSettledResult<Response>): Promise<OmmRecord[] | null> => {
        if (res.status !== 'fulfilled') return null;
        if (res.value.status === 403 || res.value.status === 429) {
          celestrakBlockedUntil = now + 60 * 60 * 1000;
          return null;
        }
        if (!res.value.ok) return null;
        const data = (await res.value.json()) as OmmRecord[];
        return Array.isArray(data) ? data : null;
      };

      const [stationsRows, gpsRows, weatherRows, visualRows] = await Promise.all([
        readRows(stationsRes),
        readRows(gpsRes),
        readRows(weatherRes),
        readRows(visualRes),
      ]);

      const satellites = mergeCelesTrakGroups(
        [
          { rows: stationsRows, defaultCategory: 'Space Station', limit: 40 },
          { rows: gpsRows, defaultCategory: 'Navigation', limit: 40 },
          { rows: weatherRows, defaultCategory: 'Weather', limit: 40 },
          { rows: visualRows, limit: 100 },
        ],
        FALLBACK_OMM_CATALOG,
        240,
      );

      if (satellites) {
        satCache = { source: 'celestrak', fetchedAt: now, satellites };
        return satCache;
      }
    } catch {
      // Fall through to TLE mirror
    }
  }

  try {
    const mirrorSats = await loadSatellitesFromTleMirror();
    if (mirrorSats) {
      satCache = { source: 'tle-api', fetchedAt: now, satellites: mirrorSats };
      return satCache;
    }
  } catch {
    // Fall back to bundled OMM catalog
  }

  satCache = {
    source: 'catalog',
    fetchedAt: now,
    satellites: FALLBACK_OMM_CATALOG,
  };
  return satCache;
}

export async function fetchSatellitesClient(): Promise<SatelliteFeedResponse> {
  if (shouldTryBackendApi()) {
    try {
      const res = await fetchWithTimeout(buildApiUrl('/api/satellites'), 6500);
      if (res.ok) {
        const data = (await res.json()) as SatelliteFeedResponse;
        if (Array.isArray(data?.satellites) && data.satellites.length > 0) {
          return data;
        }
      }
    } catch {
      // Fall through to direct browser fetch
    }
  }

  return loadSatellitesDirect();
}

async function fetchAdsbFromAdsbLol(lat: number, lon: number, distNm: number): Promise<RawAircraftRecord[]> {
  const url = `https://api.adsb.lol/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(distNm)}`;
  const res = await fetchWithTimeout(url, 6500);
  if (!res.ok) throw new Error(`adsb.lol HTTP ${res.status}`);
  const data = await res.json();
  return normalizeAdsbLolRecords(data, 160);
}

async function fetchAdsbFromAdsbFi(lat: number, lon: number, distNm: number): Promise<RawAircraftRecord[]> {
  const url = `https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(distNm)}`;
  const res = await fetchWithTimeout(url, 6500);
  if (!res.ok) throw new Error(`adsb.fi HTTP ${res.status}`);
  const data = await res.json();
  return normalizeAdsbLolRecords(data, 160);
}

async function fetchAdsbFromOpenSky(lat: number, lon: number, distNm: number): Promise<RawAircraftRecord[]> {
  const { lamin, lamax, lomin, lomax } = computeBoundingBox(lat, lon, distNm);
  const url = `https://opensky-network.org/api/states/all?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;
  const res = await fetchWithTimeout(url, 6500);
  if (!res.ok) throw new Error(`OpenSky HTTP ${res.status}`);
  const data = await res.json();
  return normalizeOpenSkyStates(data, 160);
}

async function loadAdsbDirect(lat: number, lon: number, distNm: number): Promise<AdsbFeedResponse> {
  const clampedDist = Number.isFinite(distNm) ? Math.min(250, Math.max(25, distNm)) : 150;
  const cacheKey = `${lat.toFixed(1)},${lon.toFixed(1)},${Math.round(clampedDist / 10) * 10}`;
  const cached = adsbCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < ADSB_CACHE_TTL_MS) {
    return cached;
  }

  try {
    const aircraft = await fetchAdsbFromAdsbLol(lat, lon, clampedDist);
    const entry: AdsbFeedResponse = { source: 'adsb.lol', fetchedAt: Date.now(), aircraft };
    adsbCache.set(cacheKey, entry);
    return entry;
  } catch (adsbLolErr) {
    try {
      const aircraft = await fetchAdsbFromAdsbFi(lat, lon, clampedDist);
      const entry: AdsbFeedResponse = { source: 'adsb.fi', fetchedAt: Date.now(), aircraft };
      adsbCache.set(cacheKey, entry);
      return entry;
    } catch {
      try {
        const aircraft = await fetchAdsbFromOpenSky(lat, lon, clampedDist);
        const entry: AdsbFeedResponse = { source: 'opensky', fetchedAt: Date.now(), aircraft };
        adsbCache.set(cacheKey, entry);
        return entry;
      } catch (openSkyErr) {
        const message =
          adsbLolErr instanceof Error ? adsbLolErr.message : String(openSkyErr ?? 'Live ADS-B feed unavailable');
        return {
          source: 'unavailable',
          fetchedAt: Date.now(),
          aircraft: [],
          error: message,
        };
      }
    }
  }
}

export async function fetchAdsbClient(lat: number, lon: number, distNm = 150): Promise<AdsbFeedResponse> {
  if (shouldTryBackendApi()) {
    try {
      const params = new URLSearchParams({
        lat: String(lat),
        lon: String(lon),
        dist: String(distNm),
      });
      const res = await fetchWithTimeout(buildApiUrl(`/api/adsb?${params.toString()}`), 7000);
      if (res.ok) {
        const data = (await res.json()) as AdsbFeedResponse;
        if (data && Array.isArray(data.aircraft) && data.source !== 'unavailable') {
          return data;
        }
      }
    } catch {
      // Fall through to direct browser ADS-B providers
    }
  }

  return loadAdsbDirect(lat, lon, distNm);
}
