import type { OmmRecord, RawAircraftRecord } from '../types/sky';

export function categorizeOmm(name: string, fallbackCategory?: string): string {
  if (fallbackCategory) return fallbackCategory;
  const upper = name.toUpperCase();
  if (upper.includes('ISS') || upper.includes('CSS') || upper.includes('TIANGONG') || upper.includes('ZARYA')) {
    return 'Space Station';
  }
  if (
    upper.includes('NOAA') ||
    upper.includes('GOES') ||
    upper.includes('METOP') ||
    upper.includes('SUOMI') ||
    upper.includes('HIMAWARI') ||
    upper.includes('METEOSAT')
  ) {
    return 'Weather';
  }
  if (
    upper.includes('GPS') ||
    upper.includes('GALILEO') ||
    upper.includes('GLONASS') ||
    upper.includes('BEIDOU') ||
    upper.includes('NAVSTAR')
  ) {
    return 'Navigation';
  }
  if (
    upper.includes('HUBBLE') ||
    upper.includes('HST') ||
    upper.includes('FERMI') ||
    upper.includes('SWIFT') ||
    upper.includes('CHANDRA')
  ) {
    return 'Observatory';
  }
  if (
    upper.includes('STARLINK') ||
    upper.includes('ONEWEB') ||
    upper.includes('IRIDIUM') ||
    upper.includes('TDRS') ||
    upper.includes('INTELSAT')
  ) {
    return 'Communications';
  }
  if (
    upper.includes('LANDSAT') ||
    upper.includes('SENTINEL') ||
    upper.includes('TERRA') ||
    upper.includes('AQUA') ||
    upper.includes('SWOT') ||
    upper.includes('CRYOSAT')
  ) {
    return 'Earth Observation';
  }
  return 'Active Orbit';
}

export interface CelesTrakGroupBatch {
  rows: OmmRecord[] | null | undefined;
  defaultCategory?: string;
  limit: number;
}

export function mergeCelesTrakGroups(
  batches: CelesTrakGroupBatch[],
  fallbackCatalog: OmmRecord[],
  maxCount = 240,
): OmmRecord[] | null {
  const mergedMap = new Map<number, OmmRecord>();

  for (const batch of batches) {
    if (!Array.isArray(batch.rows)) continue;
    let added = 0;
    for (const row of batch.rows) {
      if (added >= batch.limit) break;
      if (!row || typeof row.NORAD_CAT_ID !== 'number' || typeof row.MEAN_MOTION !== 'number') {
        continue;
      }
      if (!mergedMap.has(row.NORAD_CAT_ID)) {
        mergedMap.set(row.NORAD_CAT_ID, {
          ...row,
          CATEGORY: categorizeOmm(row.OBJECT_NAME ?? '', batch.defaultCategory),
        });
        added++;
      }
    }
  }

  if (mergedMap.size < 15) {
    return null;
  }

  for (const item of fallbackCatalog) {
    if (!mergedMap.has(item.NORAD_CAT_ID)) {
      mergedMap.set(item.NORAD_CAT_ID, item);
    }
  }

  return Array.from(mergedMap.values()).slice(0, maxCount);
}

function formatIntlDesignator(rawDesig: string): string {
  const trimmed = rawDesig.trim();
  const match = /^(\d{2})(\d{3}[A-Z0-9]*)$/i.exec(trimmed);
  if (!match) return trimmed || 'NORAD-TLE';
  const yr = Number(match[1]);
  const fullYr = yr >= 57 ? 1900 + yr : 2000 + yr;
  return `${fullYr}-${match[2]}`;
}

export function normalizeTleApiRecords(payload: unknown, defaultCategory?: string): OmmRecord[] {
  const data = payload as
    | {
        member?: Array<{
          satelliteId?: number;
          name?: string;
          date?: string;
          line1?: string;
          line2?: string;
        }>;
      }
    | null
    | undefined;
  const members = Array.isArray(data?.member) ? data.member : [];
  const results: OmmRecord[] = [];

  for (const item of members) {
    const noradId = Number(item.satelliteId);
    const line1 = typeof item.line1 === 'string' ? item.line1.trim() : '';
    const line2 = typeof item.line2 === 'string' ? item.line2.trim() : '';
    if (!Number.isFinite(noradId) || !line1.startsWith('1 ') || !line2.startsWith('2 ')) {
      continue;
    }

    const rawName = typeof item.name === 'string' ? item.name.replace(/\s*\[Segment\s*\d+\]\s*$/i, '').trim() : '';
    const name = rawName === 'ISS' ? 'ISS (ZARYA)' : rawName || `SAT-${noradId}`;

    const inc = Number(line2.slice(8, 16).trim());
    const raan = Number(line2.slice(17, 25).trim());
    const eccRaw = line2.slice(26, 33).trim();
    const ecc = eccRaw ? Number(`0.${eccRaw}`) : NaN;
    const argp = Number(line2.slice(34, 42).trim());
    const ma = Number(line2.slice(43, 51).trim());
    const mm = Number(line2.slice(52, 63).trim());

    if (
      !Number.isFinite(inc) ||
      !Number.isFinite(raan) ||
      !Number.isFinite(ecc) ||
      !Number.isFinite(argp) ||
      !Number.isFinite(ma) ||
      !Number.isFinite(mm)
    ) {
      continue;
    }

    const objectId = formatIntlDesignator(line1.slice(9, 17));

    results.push({
      OBJECT_NAME: name,
      OBJECT_ID: objectId,
      EPOCH: typeof item.date === 'string' && item.date ? item.date : new Date().toISOString(),
      MEAN_MOTION: mm,
      ECCENTRICITY: ecc,
      INCLINATION: inc,
      RA_OF_ASC_NODE: raan,
      ARG_OF_PERICENTER: argp,
      MEAN_ANOMALY: ma,
      NORAD_CAT_ID: noradId,
      BSTAR: 0,
      MEAN_MOTION_DOT: 0,
      MEAN_MOTION_DDOT: 0,
      CATEGORY: categorizeOmm(name, defaultCategory),
      TLE_LINE1: line1,
      TLE_LINE2: line2,
    });
  }

  return results;
}

export function normalizeAdsbLolRecords(payload: unknown, limit = 160): RawAircraftRecord[] {
  const data = payload as
    | { ac?: Array<Record<string, unknown>>; aircraft?: Array<Record<string, unknown>> }
    | null
    | undefined;
  const list = Array.isArray(data?.ac) ? data.ac : Array.isArray(data?.aircraft) ? data.aircraft : [];
  const normalized: RawAircraftRecord[] = [];

  for (const ac of list) {
    const acLat = Number(ac.lat);
    const acLon = Number(ac.lon);
    if (!Number.isFinite(acLat) || !Number.isFinite(acLon)) continue;

    const rawAlt = ac.alt_baro === 'ground' ? 0 : Number(ac.alt_baro ?? ac.alt_geom ?? 0);
    const altFt = Number.isFinite(rawAlt) ? Math.max(0, rawAlt) : 0;
    const gs = Number(ac.gs ?? 0);
    const track = Number(ac.track ?? 0);
    const vert = Number(ac.baro_rate ?? ac.geom_rate ?? 0);
    const hex = String(ac.hex ?? '').trim().toUpperCase();
    if (!hex) continue;

    const callsign = String(ac.flight ?? ac.r ?? hex).trim() || hex;

    normalized.push({
      hex,
      callsign,
      registration: typeof ac.r === 'string' ? ac.r.trim() : undefined,
      aircraftType: typeof ac.t === 'string' ? ac.t.trim() : undefined,
      operator: typeof ac.ownOp === 'string' ? ac.ownOp.trim() : undefined,
      lat: acLat,
      lon: acLon,
      altFt,
      groundSpeedKts: Number.isFinite(gs) ? gs : 0,
      trackDeg: Number.isFinite(track) ? ((track % 360) + 360) % 360 : 0,
      vertRateFpm: Number.isFinite(vert) ? vert : 0,
      squawk: typeof ac.squawk === 'string' ? ac.squawk : undefined,
      category: typeof ac.category === 'string' ? ac.category : undefined,
    });
  }

  return normalized.slice(0, limit);
}

export function computeBoundingBox(lat: number, lon: number, distNm: number) {
  const degLat = distNm / 60;
  const degLon = distNm / (60 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return {
    lamin: Math.max(-90, lat - degLat).toFixed(3),
    lamax: Math.min(90, lat + degLat).toFixed(3),
    lomin: Math.max(-180, lon - degLon).toFixed(3),
    lomax: Math.min(180, lon + degLon).toFixed(3),
  };
}

export function normalizeOpenSkyStates(payload: unknown, limit = 160): RawAircraftRecord[] {
  const data = payload as { states?: unknown[][] | null } | null | undefined;
  const states = Array.isArray(data?.states) ? data.states : [];
  const normalized: RawAircraftRecord[] = [];

  for (const st of states) {
    if (!Array.isArray(st) || st.length < 12) continue;
    const hex = String(st[0] ?? '').trim().toUpperCase();
    const callsign = String(st[1] ?? hex).trim() || hex;
    const acLon = Number(st[5]);
    const acLat = Number(st[6]);
    if (!hex || !Number.isFinite(acLat) || !Number.isFinite(acLon)) continue;

    const baroMeters = Number(st[7] ?? st[13] ?? 0);
    const onGround = Boolean(st[8]);
    const velMs = Number(st[9] ?? 0);
    const trackDeg = Number(st[10] ?? 0);
    const vertMs = Number(st[11] ?? 0);

    normalized.push({
      hex,
      callsign,
      lat: acLat,
      lon: acLon,
      altFt: onGround ? 0 : Math.max(0, Math.round(baroMeters * 3.28084)),
      groundSpeedKts: Number.isFinite(velMs) ? Math.round(velMs * 1.94384) : 0,
      trackDeg: Number.isFinite(trackDeg) ? ((trackDeg % 360) + 360) % 360 : 0,
      vertRateFpm: Number.isFinite(vertMs) ? Math.round(vertMs * 196.85) : 0,
      squawk: typeof st[14] === 'string' ? st[14] : undefined,
    });
  }

  return normalized.slice(0, limit);
}
