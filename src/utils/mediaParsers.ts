import type { FlightAirportInfo, FlightRouteInfo, TargetMediaInfo } from '../types/sky';

export interface PlanespottersResponse {
  photos?: Array<{
    thumbnail_large?: { src?: string };
    thumbnail?: { src?: string };
    link?: string;
    photographer?: string;
  }>;
}

export interface AdsbdbAircraftResponse {
  response?: {
    aircraft?: {
      type?: string;
      icao_type?: string;
      manufacturer?: string;
      registration?: string;
      registered_owner?: string;
      registered_owner_country_name?: string;
      url_photo?: string | null;
      url_photo_thumbnail?: string | null;
    };
  };
}

export interface AdsbdbRouteResponse {
  response?: {
    flightroute?: {
      callsign?: string;
      airline?: { name?: string };
      origin?: Record<string, unknown>;
      destination?: Record<string, unknown>;
    };
  };
}

export function isLikelyFlightCallsign(callsign: string, hex: string): boolean {
  const cleanCall = callsign.trim().toUpperCase();
  const cleanHex = hex.trim().toUpperCase();
  return /^[A-Z]{2,3}[0-9]{1,4}[A-Z]?$/.test(cleanCall) && cleanCall !== cleanHex;
}

export function parseAirport(raw: Record<string, unknown> | undefined): FlightAirportInfo | null {
  if (!raw) return null;
  const lat = Number(raw.latitude);
  const lon = Number(raw.longitude);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const iataCode = typeof raw.iata_code === 'string' ? raw.iata_code.trim() : undefined;
  const icaoCode = typeof raw.icao_code === 'string' ? raw.icao_code.trim() : undefined;
  const code = iataCode || icaoCode;
  if (!code || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  return {
    code,
    iataCode,
    icaoCode,
    name,
    municipality: typeof raw.municipality === 'string' ? raw.municipality.trim() : undefined,
    country: typeof raw.country_name === 'string' ? raw.country_name.trim() : undefined,
    lat,
    lon,
  };
}

export function buildAircraftMediaInfo({
  cleanHex,
  cleanCall,
  psData,
  adsbAircraftData,
  adsbRouteData,
}: {
  cleanHex: string;
  cleanCall: string;
  psData: PlanespottersResponse | null;
  adsbAircraftData: AdsbdbAircraftResponse | null;
  adsbRouteData: AdsbdbRouteResponse | null;
}): TargetMediaInfo {
  const psPhoto = psData?.photos?.[0];
  const acMeta = adsbAircraftData?.response?.aircraft;

  const imageUrl =
    psPhoto?.thumbnail_large?.src ||
    psPhoto?.thumbnail?.src ||
    acMeta?.url_photo_thumbnail ||
    acMeta?.url_photo ||
    null;

  const attribution = psPhoto?.photographer
    ? `Photo by ${psPhoto.photographer} · Planespotters`
    : acMeta?.url_photo_thumbnail || acMeta?.url_photo
      ? 'Aircraft photo · Airport-Data'
      : undefined;

  const sourceUrl = psPhoto?.link || undefined;

  const routeRaw = adsbRouteData?.response?.flightroute;
  const origin = parseAirport(routeRaw?.origin);
  const destination = parseAirport(routeRaw?.destination);
  const route: FlightRouteInfo | null =
    origin && destination
      ? {
          callsign: cleanCall,
          airlineName: routeRaw?.airline?.name,
          origin,
          destination,
        }
      : null;

  const modelLabel = [acMeta?.manufacturer, acMeta?.type].filter(Boolean).join(' ').trim();

  return {
    imageUrl,
    imageAlt: `${modelLabel || cleanCall || cleanHex} aircraft photo`,
    attribution,
    sourceUrl,
    aircraftDetails: acMeta
      ? {
          manufacturer: acMeta.manufacturer,
          model: acMeta.type,
          registration: acMeta.registration,
          owner: acMeta.registered_owner,
          country: acMeta.registered_owner_country_name,
        }
      : undefined,
    route,
  };
}
