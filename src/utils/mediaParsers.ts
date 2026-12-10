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

export function normalizeBackendMediaResponse(
  raw: unknown,
  cleanHex: string,
  cleanCall: string,
): TargetMediaInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  let normalizedRoute: FlightRouteInfo | null = null;
  if (obj.route && typeof obj.route === 'object') {
    const r = obj.route as Record<string, unknown>;
    const rawOrigin = r.origin as Record<string, unknown> | undefined;
    const rawDest = r.destination as Record<string, unknown> | undefined;

    const toAirport = (ap: Record<string, unknown> | undefined): FlightAirportInfo | null => {
      if (!ap) return null;
      const lat = Number(ap.lat ?? ap.latitude);
      const lon = Number(ap.lon ?? ap.longitude);
      const code =
        (typeof ap.code === 'string' && ap.code.trim()) ||
        (typeof ap.iataCode === 'string' && ap.iataCode.trim()) ||
        (typeof ap.iata_code === 'string' && ap.iata_code.trim()) ||
        (typeof ap.icaoCode === 'string' && ap.icaoCode.trim()) ||
        (typeof ap.icao_code === 'string' && ap.icao_code.trim()) ||
        '';
      const name = typeof ap.name === 'string' ? ap.name.trim() : '';
      if (!code || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return {
        code,
        iataCode:
          (typeof ap.iataCode === 'string' ? ap.iataCode : typeof ap.iata_code === 'string' ? ap.iata_code : undefined),
        icaoCode:
          (typeof ap.icaoCode === 'string' ? ap.icaoCode : typeof ap.icao_code === 'string' ? ap.icao_code : undefined),
        name,
        municipality: typeof ap.municipality === 'string' ? ap.municipality.trim() : undefined,
        country:
          typeof ap.country === 'string'
            ? ap.country.trim()
            : typeof ap.country_name === 'string'
              ? ap.country_name.trim()
              : undefined,
        lat,
        lon,
      };
    };

    const origin = toAirport(rawOrigin);
    const destination = toAirport(rawDest);
    if (origin && destination) {
      normalizedRoute = {
        callsign: typeof r.callsign === 'string' && r.callsign.trim() ? r.callsign.trim() : cleanCall,
        airlineName: typeof r.airlineName === 'string' ? r.airlineName : undefined,
        origin,
        destination,
      };
    }
  }

  return {
    imageUrl: typeof obj.imageUrl === 'string' && obj.imageUrl.trim() ? obj.imageUrl.trim() : null,
    imageAlt:
      typeof obj.imageAlt === 'string' && obj.imageAlt.trim()
        ? obj.imageAlt.trim()
        : `${cleanCall || cleanHex} aircraft photo`,
    attribution: typeof obj.attribution === 'string' ? obj.attribution : undefined,
    sourceUrl: typeof obj.sourceUrl === 'string' ? obj.sourceUrl : undefined,
    aircraftDetails:
      obj.aircraftDetails && typeof obj.aircraftDetails === 'object'
        ? (obj.aircraftDetails as TargetMediaInfo['aircraftDetails'])
        : undefined,
    route: normalizedRoute,
    summary: typeof obj.summary === 'string' ? obj.summary : undefined,
  };
}

const ICAO_AIRCRAFT_WIKI_MAP: Record<string, string> = {
  A318: 'Airbus_A318',
  A319: 'Airbus_A319',
  A320: 'Airbus_A320_family',
  A20N: 'Airbus_A320neo_family',
  A321: 'Airbus_A321',
  A21N: 'Airbus_A321',
  A332: 'Airbus_A330',
  A333: 'Airbus_A330',
  A339: 'Airbus_A330neo',
  A343: 'Airbus_A340',
  A346: 'Airbus_A340',
  A359: 'Airbus_A350',
  A35K: 'Airbus_A350',
  A388: 'Airbus_A380',
  B712: 'Boeing_717',
  B737: 'Boeing_737_Next_Generation',
  B738: 'Boeing_737_Next_Generation',
  B739: 'Boeing_737_Next_Generation',
  B38M: 'Boeing_737_MAX',
  B39M: 'Boeing_737_MAX',
  B744: 'Boeing_747-400',
  B748: 'Boeing_747-8',
  B752: 'Boeing_757',
  B753: 'Boeing_757',
  B763: 'Boeing_767',
  B764: 'Boeing_767',
  B772: 'Boeing_777',
  B77L: 'Boeing_777',
  B77W: 'Boeing_777',
  B788: 'Boeing_787_Dreamliner',
  B789: 'Boeing_787_Dreamliner',
  B78X: 'Boeing_787_Dreamliner',
  BCS1: 'Airbus_A220',
  BCS3: 'Airbus_A220',
  CRJ2: 'Bombardier_CRJ100/200',
  CRJ7: 'Bombardier_CRJ700_series',
  CRJ9: 'Bombardier_CRJ700_series',
  E170: 'Embraer_E-Jet_family',
  E75L: 'Embraer_E-Jet_family',
  E75S: 'Embraer_E-Jet_family',
  E190: 'Embraer_E-Jet_family',
  E290: 'Embraer_E-Jet_E2_family',
  DH8D: 'De_Havilland_Canada_Dash_8',
  AT76: 'ATR_72',
  C172: 'Cessna_172',
  C182: 'Cessna_182_Skylane',
  C208: 'Cessna_208_Caravan',
  C25A: 'Cessna_CitationJet/M2',
  C56X: 'Cessna_Citation_Excel',
  C680: 'Cessna_Citation_Sovereign',
  C700: 'Cessna_Citation_Longitude',
  SR22: 'Cirrus_SR22',
  PC12: 'Pilatus_PC-12',
  GLEX: 'Bombardier_Global_Express',
  GLF4: 'Gulfstream_IV',
  GLF5: 'Gulfstream_V',
  GLF6: 'Gulfstream_G650',
  CL35: 'Bombardier_Challenger_300',
  E55P: 'Embraer_Phenom_300',
  MD11: 'McDonnell_Douglas_MD-11',
  B350: 'Beechcraft_Super_King_Air',
  BE20: 'Beechcraft_Super_King_Air',
  PA28: 'Piper_PA-28_Cherokee',
  R44: 'Robinson_R44',
  R66: 'Robinson_R66',
  EC35: 'Eurocopter_EC135',
  S76: 'Sikorsky_S-76',
};

export function mapAircraftTypeToWikiTopic(
  aircraftType?: string,
  manufacturer?: string,
  model?: string,
): string {
  const code = String(aircraftType ?? '').trim().toUpperCase();
  if (code && ICAO_AIRCRAFT_WIKI_MAP[code]) {
    return ICAO_AIRCRAFT_WIKI_MAP[code];
  }

  const desc = `${manufacturer ?? ''} ${model ?? ''}`.toUpperCase();
  if (desc.includes('737 MAX')) return 'Boeing_737_MAX';
  if (desc.includes('737')) return 'Boeing_737';
  if (desc.includes('747')) return 'Boeing_747';
  if (desc.includes('757')) return 'Boeing_757';
  if (desc.includes('767')) return 'Boeing_767';
  if (desc.includes('777')) return 'Boeing_777';
  if (desc.includes('787')) return 'Boeing_787_Dreamliner';
  if (desc.includes('A320')) return 'Airbus_A320_family';
  if (desc.includes('A321')) return 'Airbus_A321';
  if (desc.includes('A330')) return 'Airbus_A330';
  if (desc.includes('A350')) return 'Airbus_A350';
  if (desc.includes('A380')) return 'Airbus_A380';
  if (desc.includes('A220')) return 'Airbus_A220';
  if (desc.includes('EMBRAER') || desc.includes('E175')) return 'Embraer_E-Jet_family';
  if (desc.includes('CRJ')) return 'Bombardier_CRJ700_series';
  if (desc.includes('CITATION')) return 'Cessna_Citation_family';
  if (desc.includes('CESSNA') || desc.includes('172')) return 'Cessna_172';
  if (desc.includes('GULFSTREAM')) return 'Gulfstream_G650';
  if (desc.includes('CIRRUS')) return 'Cirrus_SR22';
  if (desc.includes('PILATUS')) return 'Pilatus_PC-12';
  if (desc.includes('AIRBUS')) return 'Airbus';
  if (desc.includes('BOEING')) return 'Boeing_Commercial_Airplanes';

  if (code.startsWith('B7')) return 'Boeing_Commercial_Airplanes';
  if (code.startsWith('A3')) return 'Airbus';
  if (code.startsWith('H') || code.startsWith('R4') || code.startsWith('EC')) return 'Helicopter';
  return 'Commercial_aircraft';
}

