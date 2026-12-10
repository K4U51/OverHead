import type { TargetMediaInfo } from '../types/sky';
import {
  buildAircraftMediaInfo,
  isLikelyFlightCallsign,
  mapAircraftTypeToWikiTopic,
  normalizeBackendMediaResponse,
  type AdsbdbAircraftResponse,
  type AdsbdbRouteResponse,
} from '../utils/mediaParsers';
import { mapSatelliteToWikiTopic } from '../utils/skyMath';
import { apiUrl, detectApiBackend } from './skyFeeds';

const MEDIA_CACHE_TTL_MS = 15 * 60 * 1000;
const mediaCache = new Map<string, { fetchedAt: number; data: TargetMediaInfo }>();

interface WikiSummaryResponse {
  title?: string;
  extract?: string;
  thumbnail?: { source?: string };
  originalimage?: { source?: string };
  content_urls?: { desktop?: { page?: string } };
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

async function fetchWikiAircraftFallback(
  aircraftType?: string,
  manufacturer?: string,
  model?: string,
): Promise<{ imageUrl: string | null; attribution?: string; sourceUrl?: string; title?: string }> {
  const topic = mapAircraftTypeToWikiTopic(aircraftType, manufacturer, model);
  const wiki = await fetchJsonOrNull<WikiSummaryResponse>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic)}`,
    4500,
  );
  const imageUrl = wiki?.thumbnail?.source || wiki?.originalimage?.source || null;
  return {
    imageUrl,
    attribution: imageUrl ? `Wikimedia / Wikipedia (${wiki?.title ?? topic.replace(/_/g, ' ')})` : undefined,
    sourceUrl: wiki?.content_urls?.desktop?.page,
    title: wiki?.title,
  };
}

export async function fetchAircraftMediaAndRoute(
  hex: string,
  callsign?: string,
  aircraftType?: string,
): Promise<TargetMediaInfo | null> {
  const cleanHex = String(hex ?? '').trim().toUpperCase();
  const cleanCall = String(callsign ?? '').trim().toUpperCase();
  const cleanType = String(aircraftType ?? '').trim().toUpperCase();

  if (!/^[0-9A-F]{4,8}$/.test(cleanHex)) {
    return null;
  }
  if (cleanCall && !/^[0-9A-Z\-]{2,12}$/.test(cleanCall)) {
    return null;
  }

  const cacheKey = `ac:${cleanHex}:${cleanCall}:${cleanType}`;
  const cached = mediaCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < MEDIA_CACHE_TTL_MS) {
    return cached.data;
  }

  let info: TargetMediaInfo | null = null;
  const hasBackend = await detectApiBackend();

  if (hasBackend) {
    const params = new URLSearchParams({ hex: cleanHex });
    if (cleanCall) params.set('callsign', cleanCall);
    const rawBackend = await fetchJsonOrNull<unknown>(
      apiUrl(`/api/aircraft-media?${params.toString()}`),
      5500,
    );
    info = normalizeBackendMediaResponse(rawBackend, cleanHex, cleanCall);
  }

  // Direct CORS-enabled ADSBdb fallback (never calls planespotters.net directly to avoid CORS failures)
  if (!info) {
    const wantRoute = isLikelyFlightCallsign(cleanCall, cleanHex);
    const [adsbAircraftData, adsbRouteData] = await Promise.all([
      fetchJsonOrNull<AdsbdbAircraftResponse>(
        `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(cleanHex)}`,
      ),
      wantRoute
        ? fetchJsonOrNull<AdsbdbRouteResponse>(
            `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(cleanCall)}`,
          )
        : Promise.resolve(null),
    ]);

    info = buildAircraftMediaInfo({
      cleanHex,
      cleanCall,
      psData: null,
      adsbAircraftData,
      adsbRouteData,
    });
  }

  // If tail-number photo isn't on Planespotters or static hosting lacks proxy, use aircraft model Wikipedia photo
  if (!info.imageUrl) {
    const modelWiki = await fetchWikiAircraftFallback(
      cleanType,
      info.aircraftDetails?.manufacturer,
      info.aircraftDetails?.model,
    );
    if (modelWiki.imageUrl) {
      info = {
        ...info,
        imageUrl: modelWiki.imageUrl,
        imageAlt: `${modelWiki.title || cleanType || cleanCall} aircraft`,
        attribution: modelWiki.attribution,
        sourceUrl: modelWiki.sourceUrl,
      };
    }
  }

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
