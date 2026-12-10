import type { TargetMediaInfo } from '../types/sky';
import {
  buildAircraftMediaInfo,
  isLikelyFlightCallsign,
  type AdsbdbAircraftResponse,
  type AdsbdbRouteResponse,
  type PlanespottersResponse,
} from '../utils/mediaParsers';
import { mapSatelliteToWikiTopic } from '../utils/skyMath';

const API_BASE = String(import.meta.env.VITE_API_BASE ?? '')
  .trim()
  .replace(/\/+$/, '');

const MEDIA_CACHE_TTL_MS = 15 * 60 * 1000;
const mediaCache = new Map<string, { fetchedAt: number; data: TargetMediaInfo }>();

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

async function fetchJsonOrNull<T>(url: string, timeoutMs = 4500): Promise<T | null> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function cacheMediaResult(key: string, data: TargetMediaInfo): TargetMediaInfo {
  if (mediaCache.size >= 250) {
    const oldestKey = mediaCache.keys().next().value;
    if (oldestKey) mediaCache.delete(oldestKey);
  }
  mediaCache.set(key, { fetchedAt: Date.now(), data });
  return data;
}

export async function fetchAircraftMediaAndRoute(
  hex: string,
  callsign?: string,
): Promise<TargetMediaInfo | null> {
  const cleanHex = String(hex ?? '').trim().toUpperCase();
  const cleanCall = String(callsign ?? '').trim().toUpperCase();

  if (!/^[0-9A-F]{4,8}$/.test(cleanHex)) {
    return null;
  }
  if (cleanCall && !/^[0-9A-Z\-]{2,12}$/.test(cleanCall)) {
    return null;
  }

  const cacheKey = `ac:${cleanHex}:${cleanCall}`;
  const cached = mediaCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < MEDIA_CACHE_TTL_MS) {
    return cached.data;
  }

  if (shouldTryBackendApi()) {
    try {
      const params = new URLSearchParams({ hex: cleanHex });
      if (cleanCall) params.set('callsign', cleanCall);
      const res = await fetchJsonOrNull<TargetMediaInfo>(
        buildApiUrl(`/api/aircraft-media?${params.toString()}`),
        5500,
      );
      if (res) {
        return cacheMediaResult(cacheKey, res);
      }
    } catch {
      // Fall through to direct public APIs
    }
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

  return cacheMediaResult(cacheKey, info);
}

export async function fetchSatelliteMedia(
  noradId: number,
  name: string,
  category: string,
): Promise<TargetMediaInfo | null> {
  const topic = mapSatelliteToWikiTopic(name, category);
  if (!topic) return null;

  const cacheKey = `sat:${noradId}:${topic}`;
  const cached = mediaCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < MEDIA_CACHE_TTL_MS) {
    return cached.data;
  }

  interface WikiSummaryResponse {
    title?: string;
    extract?: string;
    thumbnail?: { source?: string };
    originalimage?: { source?: string };
    content_urls?: { desktop?: { page?: string } };
  }

  const summary = await fetchJsonOrNull<WikiSummaryResponse>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic)}`,
    5000,
  );

  if (!summary) return null;

  const info: TargetMediaInfo = {
    imageUrl: summary.thumbnail?.source || summary.originalimage?.source || null,
    imageAlt: `${summary.title || name} imagery`,
    attribution: summary.title ? `Wikipedia · ${summary.title}` : 'Wikipedia',
    sourceUrl: summary.content_urls?.desktop?.page,
    summary: summary.extract,
  };

  return cacheMediaResult(cacheKey, info);
}
