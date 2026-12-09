import { FALLBACK_OMM_CATALOG } from '../data/fallbackSatellites';
import type { OmmRecord, RawAircraftRecord } from '../types/sky';
import { mergeCelesTrakGroups } from '../utils/feedNormalizers';

const API_BASE = (import.meta.env.VITE_API_BASE ?? '').trim().replace(/\/+$/, '');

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
    const timer = window.setTimeout(() => controller.abort(), 5000);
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

async function fetchJsonWithTimeout(url: string, timeoutMs = 9000): Promise<unknown> {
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
  source: 'celestrak' | 'catalog';
  fetchedAt: number;
  satellites: OmmRecord[];
}

export async function fetchSatellitesClient(): Promise<SatellitesFeedResult> {
  const hasBackend = await detectApiBackend();

  if (hasBackend) {
    try {
      const data = (await fetchJsonWithTimeout(apiUrl('/api/satellites'), 9500)) as {
        source?: 'celestrak' | 'catalog';
        fetchedAt?: number;
        satellites?: OmmRecord[];
      };
      if (Array.isArray(data?.satellites) && data.satellites.length > 0) {
        return {
          source: data.source ?? 'catalog',
          fetchedAt: data.fetchedAt ?? Date.now(),
          satellites: data.satellites,
        };
      }
    } catch {
      // Fall through to direct browser CelesTrak fetch
    }
  }

  // Direct browser fetch from CelesTrak (supports Access-Control-Allow-Origin: *)
  try {
    const [stationsRes, gpsRes, weatherRes, visualRes] = await Promise.allSettled([
      fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json', 9500),
      fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=gps-ops&FORMAT=json', 9500),
      fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=json', 9500),
      fetchJsonWithTimeout('https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=json', 9500),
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
      return {
        source: 'celestrak',
        fetchedAt: Date.now(),
        satellites: merged,
      };
    }
  } catch {
    // Fall back to curated NORAD catalog below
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

export async function fetchAdsbClient(lat: number, lon: number, distNm = 160): Promise<AdsbFeedResult> {
  const hasBackend = await detectApiBackend();

  if (hasBackend) {
    try {
      const url = apiUrl(`/api/adsb?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&dist=${Math.round(distNm)}`);
      const data = (await fetchJsonWithTimeout(url, 11000)) as AdsbFeedResult;
      if (data && Array.isArray(data.aircraft)) {
        return {
          source: data.source ?? 'unavailable',
          fetchedAt: data.fetchedAt ?? Date.now(),
          aircraft: data.aircraft,
          error: data.error,
        };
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

  return {
    source: 'unavailable',
    fetchedAt: Date.now(),
    aircraft: [],
    error: 'Static GitHub Pages hosting cannot bypass ADS-B CORS; set VITE_API_BASE to enable live aircraft.',
  };
}
