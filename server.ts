import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { FALLBACK_OMM_CATALOG } from './src/data/fallbackSatellites.ts';
import type { OmmRecord, RawAircraftRecord, TargetMediaInfo } from './src/types/sky.ts';
import {
  computeBoundingBox,
  mergeCelesTrakGroups,
  normalizeAdsbLolRecords,
  normalizeOpenSkyStates,
  normalizeTleApiRecords,
} from './src/utils/feedNormalizers.ts';
import {
  buildAircraftMediaInfo,
  isLikelyFlightCallsign,
  type AdsbdbAircraftResponse,
  type AdsbdbRouteResponse,
  type PlanespottersResponse,
} from './src/utils/mediaParsers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

interface SatCacheEntry {
  source: 'celestrak' | 'tle-api' | 'catalog';
  fetchedAt: number;
  satellites: OmmRecord[];
}

let satCache: SatCacheEntry | null = null;
let celestrakBlockedUntil = 0;
const SAT_LIVE_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const SAT_FALLBACK_CACHE_TTL_MS = 30 * 1000;

async function fetchWithTimeout(url: string, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'OverHead/1.0 (Open-Source Sky Visualizer)',
        Accept: 'application/json',
      },
    });
  } finally {
    clearTimeout(timer);
  }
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
      // Retry transient timeout/network error once
    }
    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return null;
}

async function loadSatellitesFromTleMirror(): Promise<OmmRecord[] | null> {
  const [p1, gps] = await Promise.all([
    fetchTleBatch('https://tle.ivanstanojevic.me/api/tle/?page=1&page-size=100&sort=popularity&sort-dir=desc'),
    fetchTleBatch('https://tle.ivanstanojevic.me/api/tle/?search=GPS&page-size=50', 'Navigation'),
  ]);

  await new Promise((r) => setTimeout(r, 120));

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

async function loadSatellites(): Promise<SatCacheEntry> {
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
      // Fall through to open-source TLE mirror
    }
  }

  try {
    const mirrorSats = await loadSatellitesFromTleMirror();
    if (mirrorSats) {
      satCache = { source: 'tle-api', fetchedAt: now, satellites: mirrorSats };
      return satCache;
    }
  } catch {
    // Fall back to curated NORAD OMM catalog below
  }

  satCache = {
    source: 'catalog',
    fetchedAt: now,
    satellites: FALLBACK_OMM_CATALOG,
  };
  return satCache;
}

interface AdsbCacheEntry {
  source: 'adsb.lol' | 'adsb.fi' | 'opensky';
  fetchedAt: number;
  aircraft: RawAircraftRecord[];
}

const adsbCache = new Map<string, AdsbCacheEntry>();
const ADSB_CACHE_TTL_MS = 10 * 1000;
const ADSB_STALE_FALLBACK_MS = 5 * 60 * 1000;

async function fetchAdsbFromAdsbLol(lat: number, lon: number, distNm: number): Promise<RawAircraftRecord[]> {
  const url = `https://api.adsb.lol/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(distNm)}`;
  const res = await fetchWithTimeout(url, 4500);
  if (!res.ok) {
    throw new Error(`adsb.lol HTTP ${res.status}`);
  }
  const data = await res.json();
  return normalizeAdsbLolRecords(data, 160);
}

async function fetchAdsbFromAdsbFi(lat: number, lon: number, distNm: number): Promise<RawAircraftRecord[]> {
  const url = `https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(distNm)}`;
  const res = await fetchWithTimeout(url, 4500);
  if (!res.ok) {
    throw new Error(`adsb.fi HTTP ${res.status}`);
  }
  const data = await res.json();
  return normalizeAdsbLolRecords(data, 160);
}

async function fetchAdsbFromOpenSky(lat: number, lon: number, distNm: number): Promise<RawAircraftRecord[]> {
  const { lamin, lamax, lomin, lomax } = computeBoundingBox(lat, lon, distNm);
  const url = `https://opensky-network.org/api/states/all?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;
  const res = await fetchWithTimeout(url, 4500);
  if (!res.ok) {
    throw new Error(`OpenSky HTTP ${res.status}`);
  }
  const data = await res.json();
  return normalizeOpenSkyStates(data, 160);
}

interface MediaCacheEntry {
  fetchedAt: number;
  data: TargetMediaInfo;
}

const aircraftMediaCache = new Map<string, MediaCacheEntry>();
const MEDIA_CACHE_TTL_MS = 15 * 60 * 1000;

async function fetchJsonOrNull<T>(url: string, timeoutMs = 4500): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, timeoutMs);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json());

  app.use('/api', (_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/satellites', async (_req, res) => {
    const result = await loadSatellites();
    res.json(result);
  });

  app.get('/api/adsb', async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const distRaw = Number(req.query.dist ?? 150);
    const dist = Number.isFinite(distRaw) ? Math.min(250, Math.max(25, distRaw)) : 150;

    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      res.status(400).json({ error: 'Valid lat and lon query parameters are required.' });
      return;
    }

    const cacheKey = `${lat.toFixed(1)},${lon.toFixed(1)},${Math.round(dist / 10) * 10}`;
    const cached = adsbCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < ADSB_CACHE_TTL_MS) {
      res.json(cached);
      return;
    }

    try {
      const winner = await Promise.any([
        fetchAdsbFromAdsbLol(lat, lon, dist).then((aircraft) => ({ source: 'adsb.lol' as const, aircraft })),
        fetchAdsbFromAdsbFi(lat, lon, dist).then((aircraft) => ({ source: 'adsb.fi' as const, aircraft })),
      ]);
      const entry: AdsbCacheEntry = { source: winner.source, fetchedAt: Date.now(), aircraft: winner.aircraft };
      adsbCache.set(cacheKey, entry);
      res.json(entry);
      return;
    } catch (raceErr) {
      try {
        const aircraft = await fetchAdsbFromOpenSky(lat, lon, dist);
        const entry: AdsbCacheEntry = { source: 'opensky', fetchedAt: Date.now(), aircraft };
        adsbCache.set(cacheKey, entry);
        res.json(entry);
        return;
      } catch (openSkyErr) {
        if (cached && Date.now() - cached.fetchedAt < ADSB_STALE_FALLBACK_MS) {
          res.json(cached);
          return;
        }
        const message =
          openSkyErr instanceof Error
            ? openSkyErr.message
            : raceErr instanceof Error
              ? raceErr.message
              : 'Live ADS-B feed unavailable';
        res.json({
          source: 'unavailable',
          fetchedAt: Date.now(),
          aircraft: [],
          error: message,
        });
      }
    }
  });

  app.get('/api/aircraft-media', async (req, res) => {
    const cleanHex = String(req.query.hex ?? '').trim().toUpperCase();
    const cleanCall = String(req.query.callsign ?? '').trim().toUpperCase();

    if (!/^[0-9A-F]{4,8}$/.test(cleanHex)) {
      res.status(400).json({ error: 'Valid ICAO hex parameter is required.' });
      return;
    }
    if (cleanCall && !/^[0-9A-Z\-]{2,12}$/.test(cleanCall)) {
      res.status(400).json({ error: 'Invalid callsign parameter.' });
      return;
    }

    const cacheKey = `${cleanHex}:${cleanCall}`;
    const cached = aircraftMediaCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < MEDIA_CACHE_TTL_MS) {
      res.json(cached.data);
      return;
    }

    const wantRoute = isLikelyFlightCallsign(cleanCall, cleanHex);
    const [psData, adsbAircraftData, adsbRouteData] = await Promise.all([
      fetchJsonOrNull<PlanespottersResponse>(
        `https://api.planespotters.net/pub/photos/hex/${encodeURIComponent(cleanHex)}`,
      ),
      fetchJsonOrNull<AdsbdbAircraftResponse>(
        `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(cleanHex)}`,
      ),
      wantRoute
        ? fetchJsonOrNull<AdsbdbRouteResponse>(
            `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(cleanCall)}`,
          )
        : Promise.resolve(null),
    ]);

    const info = buildAircraftMediaInfo({
      cleanHex,
      cleanCall,
      psData,
      adsbAircraftData,
      adsbRouteData,
    });

    if (aircraftMediaCache.size >= 250) {
      const oldestKey = aircraftMediaCache.keys().next().value;
      if (oldestKey) aircraftMediaCache.delete(oldestKey);
    }
    aircraftMediaCache.set(cacheKey, { fetchedAt: Date.now(), data: info });
    res.json(info);
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OverHead server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
