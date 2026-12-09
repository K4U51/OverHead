import type { TargetMediaInfo } from '../types/sky';
import {
  buildAircraftMediaInfo,
  isLikelyFlightCallsign,
  type AdsbdbAircraftResponse,
  type AdsbdbRouteResponse,
} from '../utils/mediaParsers';
import { mapSatelliteToWikiTopic } from '../utils/skyMath';
import { apiUrl, detectApiBackend } from './skyFeeds';

const mediaCache = new Map<string, TargetMediaInfo>();
const inFlightMedia = new Map<string, Promise<TargetMediaInfo>>();

async function fetchJsonSafe<T>(url: string, timeoutMs = 4500): Promise<T | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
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
    window.clearTimeout(timer);
  }
}

export async function fetchAircraftMediaAndRoute(
  hex: string,
  callsign: string,
): Promise<TargetMediaInfo> {
  const cleanHex = hex.trim().toUpperCase();
  const cleanCall = callsign.trim().toUpperCase();
  const cacheKey = `ac:${cleanHex}:${cleanCall}`;

  const existing = mediaCache.get(cacheKey);
  if (existing) return existing;

  const pending = inFlightMedia.get(cacheKey);
  if (pending) return pending;

  const promise = (async (): Promise<TargetMediaInfo> => {
    const hasBackend = await detectApiBackend();

    let result: TargetMediaInfo | null = null;

    if (hasBackend) {
      result = await fetchJsonSafe<TargetMediaInfo>(
        apiUrl(
          `/api/aircraft-media?hex=${encodeURIComponent(cleanHex)}&callsign=${encodeURIComponent(cleanCall)}`,
        ),
        6500,
      );
    }

    // Static GitHub Pages fallback (skips direct planespotters.net call to avoid CORS errors)
    if (!result) {
      const wantRoute = isLikelyFlightCallsign(cleanCall, cleanHex);
      const [adsbAircraftData, adsbRouteData] = await Promise.all([
        fetchJsonSafe<AdsbdbAircraftResponse>(
          `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(cleanHex)}`,
        ),
        wantRoute
          ? fetchJsonSafe<AdsbdbRouteResponse>(
              `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(cleanCall)}`,
            )
          : Promise.resolve(null),
      ]);

      result = buildAircraftMediaInfo({
        cleanHex,
        cleanCall,
        psData: null,
        adsbAircraftData,
        adsbRouteData,
      });
    }

    mediaCache.set(cacheKey, result);
    inFlightMedia.delete(cacheKey);
    return result;
  })();

  inFlightMedia.set(cacheKey, promise);
  return promise;
}

export async function fetchSatelliteMedia(
  noradId: number,
  name: string,
  category: string,
): Promise<TargetMediaInfo> {
  const topic = mapSatelliteToWikiTopic(name, category);
  const cacheKey = `sat:${noradId}:${topic ?? 'none'}`;

  const existing = mediaCache.get(cacheKey);
  if (existing) return existing;

  const pending = inFlightMedia.get(cacheKey);
  if (pending) return pending;

  const promise = (async (): Promise<TargetMediaInfo> => {
    if (!topic) {
      const empty: TargetMediaInfo = { imageUrl: null, imageAlt: `${name} satellite` };
      mediaCache.set(cacheKey, empty);
      inFlightMedia.delete(cacheKey);
      return empty;
    }

    const wiki = await fetchJsonSafe<{
      title?: string;
      extract?: string;
      thumbnail?: { source?: string };
      originalimage?: { source?: string };
      content_urls?: { desktop?: { page?: string } };
    }>(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic)}`);

    const imageUrl = wiki?.thumbnail?.source || wiki?.originalimage?.source || null;
    const summary = wiki?.extract
      ? wiki.extract.split('. ').slice(0, 2).join('. ').replace(/\.?$/, '.')
      : undefined;

    const result: TargetMediaInfo = {
      imageUrl,
      imageAlt: `${name} (${wiki?.title ?? category})`,
      attribution: imageUrl ? `Wikimedia / Wikipedia (${wiki?.title ?? topic.replace(/_/g, ' ')})` : undefined,
      sourceUrl: wiki?.content_urls?.desktop?.page,
      summary,
    };

    mediaCache.set(cacheKey, result);
    inFlightMedia.delete(cacheKey);
    return result;
  })();

  inFlightMedia.set(cacheKey, promise);
  return promise;
}
