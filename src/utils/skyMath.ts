import * as satellite from 'satellite.js';
import type {
  AircraftState,
  ObserverLocation,
  OmmRecord,
  OrbitPoint,
  PassPrediction,
  RawAircraftRecord,
  SatelliteState,
} from '../types/sky';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371.0;
const WGS84_A_KM = 6378.137;
const WGS84_E2 = 6.69437999014e-3;

export const OVERHEAD_ELEVATION_MASK_DEG = 5;

export interface AircraftAltitudeBand {
  id: 'ground' | 'low' | 'mid' | 'high' | 'cruise';
  label: string;
  rangeLabel: string;
  colorHex: number;
  cssHex: string;
}

export const AIRCRAFT_ALTITUDE_BANDS: readonly AircraftAltitudeBand[] = [
  { id: 'ground', label: 'Ground', rangeLabel: '<1k ft', colorHex: 0x94a3b8, cssHex: '#94a3b8' },
  { id: 'low', label: 'Low', rangeLabel: '1–10k', colorHex: 0xa3e635, cssHex: '#a3e635' },
  { id: 'mid', label: 'Mid', rangeLabel: '10–25k', colorHex: 0xfbbf24, cssHex: '#fbbf24' },
  { id: 'high', label: 'High', rangeLabel: '25–35k', colorHex: 0xfb923c, cssHex: '#fb923c' },
  { id: 'cruise', label: 'Cruise', rangeLabel: '35k+ ft', colorHex: 0xc084fc, cssHex: '#c084fc' },
];

export function getAircraftAltitudeBand(altFt: number): AircraftAltitudeBand {
  const safeFt = Number.isFinite(altFt) ? Math.max(0, altFt) : 0;
  if (safeFt < 1000) return AIRCRAFT_ALTITUDE_BANDS[0];
  if (safeFt < 10000) return AIRCRAFT_ALTITUDE_BANDS[1];
  if (safeFt < 25000) return AIRCRAFT_ALTITUDE_BANDS[2];
  if (safeFt < 35000) return AIRCRAFT_ALTITUDE_BANDS[3];
  return AIRCRAFT_ALTITUDE_BANDS[4];
}

function normalizeLongitudeDeg(lonDeg: number): number {
  return (((lonDeg + 180) % 360) + 360) % 360 - 180;
}

function clampLatitudeDeg(latDeg: number): number {
  return Math.max(-90, Math.min(90, latDeg));
}

/**
 * Converts geodetic lat/lon (degrees) and visual altitude radius offset to Three.js XYZ coordinates.
 * Matches Three.js SphereGeometry equirectangular UV mapping:
 *   u = (lon + 180) / 360 -> phi = (lon + 180) * DEG2RAD
 *   v = (90 + lat) / 180  -> theta = (90 - lat) * DEG2RAD
 *   x = -r * cos(phi) * sin(theta)
 *   y =  r * cos(theta)
 *   z =  r * sin(phi) * sin(theta)
 */
export function latLonRadiusToVec3(
  latDeg: number,
  lonDeg: number,
  radius: number,
): [number, number, number] {
  const safeLat = clampLatitudeDeg(latDeg);
  const safeLon = normalizeLongitudeDeg(lonDeg);
  const phi = (safeLon + 180) * DEG2RAD;
  const theta = (90 - safeLat) * DEG2RAD;
  const sinTheta = Math.sin(theta);

  const x = -radius * Math.cos(phi) * sinTheta;
  const y = radius * Math.cos(theta);
  const z = radius * Math.sin(phi) * sinTheta;
  return [x, y, z];
}

/**
 * Maps real physical altitude (km) to a clear, legible 3D altitude above globeRadius = 1.0.
 * Aircraft (0-20 km) sit cleanly just above surface; LEO/MEO/GEO are log-compressed.
 */
export function altKmToGlobeRadius(altKm: number, kind: 'satellite' | 'aircraft', globeRadius = 1): number {
  if (kind === 'aircraft') {
    const clamped = Math.max(0, Math.min(20, altKm));
    return globeRadius + 0.01 + (clamped / 20) * 0.028;
  }
  const safeAlt = Math.max(120, altKm);
  const offset = 0.065 + Math.log10(1 + safeAlt / 140) * 0.25;
  return globeRadius + offset;
}

export function geodeticToEcefKm(latDeg: number, lonDeg: number, altKm: number): [number, number, number] {
  const lat = clampLatitudeDeg(latDeg) * DEG2RAD;
  const lon = normalizeLongitudeDeg(lonDeg) * DEG2RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const N = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);

  const x = (N + altKm) * cosLat * Math.cos(lon);
  const y = (N + altKm) * cosLat * Math.sin(lon);
  const z = (N * (1 - WGS84_E2) + altKm) * sinLat;
  return [x, y, z];
}

export function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeLookAnglesFromGeodetic(
  obsLatDeg: number,
  obsLonDeg: number,
  obsAltKm: number,
  tgtLatDeg: number,
  tgtLonDeg: number,
  tgtAltKm: number,
): { azimuthDeg: number; elevationDeg: number; slantRangeKm: number; groundRangeKm: number } {
  const [ox, oy, oz] = geodeticToEcefKm(obsLatDeg, obsLonDeg, obsAltKm);
  const [tx, ty, tz] = geodeticToEcefKm(tgtLatDeg, tgtLonDeg, tgtAltKm);

  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;

  const lat = clampLatitudeDeg(obsLatDeg) * DEG2RAD;
  const lon = normalizeLongitudeDeg(obsLonDeg) * DEG2RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const east = -sinLon * dx + cosLon * dy;
  const north = -sinLat * cosLon * dx - sinLat * sinLon * dy + cosLat * dz;
  const up = cosLat * cosLon * dx + cosLat * sinLon * dy + sinLat * dz;

  const slantRangeKm = Math.sqrt(east * east + north * north + up * up);
  const horiz = Math.sqrt(east * east + north * north);
  const elevationDeg = slantRangeKm > 1e-6 ? Math.atan2(up, horiz) * RAD2DEG : 90;
  let azimuthDeg = Math.atan2(east, north) * RAD2DEG;
  if (azimuthDeg < 0) azimuthDeg += 360;

  const groundRangeKm = haversineDistanceKm(obsLatDeg, obsLonDeg, tgtLatDeg, tgtLonDeg);

  return { azimuthDeg, elevationDeg, slantRangeKm, groundRangeKm };
}

export function enrichAircraftState(
  raw: RawAircraftRecord,
  observer: ObserverLocation,
): AircraftState {
  const altKm = raw.altFt * 0.0003048;
  const obsAltKm = observer.altMeters / 1000;
  const look = computeLookAnglesFromGeodetic(
    observer.lat,
    observer.lon,
    obsAltKm,
    raw.lat,
    raw.lon,
    altKm,
  );
  const speedKmS = raw.groundSpeedKts * 0.000514444;

  return {
    ...raw,
    lat: clampLatitudeDeg(raw.lat),
    lon: normalizeLongitudeDeg(raw.lon),
    id: `adsb-${raw.hex}`,
    kind: 'aircraft',
    altKm,
    speedKmS,
    azimuthDeg: look.azimuthDeg,
    elevationDeg: look.elevationDeg,
    slantRangeKm: look.slantRangeKm,
    groundRangeKm: look.groundRangeKm,
    isOverhead: raw.altFt >= 500 && look.elevationDeg >= 2 && look.groundRangeKm <= 320,
  };
}

export function buildSatRec(omm: OmmRecord): satellite.SatRec {
  if (omm.TLE_LINE1 && omm.TLE_LINE2) {
    return satellite.twoline2satrec(omm.TLE_LINE1, omm.TLE_LINE2);
  }
  return satellite.json2satrec({
    ...omm,
    ELEMENT_SET_NO: omm.ELEMENT_SET_NO ?? 999,
    CLASSIFICATION_TYPE: omm.CLASSIFICATION_TYPE === 'C' ? 'C' : 'U',
    EPHEMERIS_TYPE: 0,
  });
}

export function classifyOrbitRegime(altKm: number, eccentricity: number): 'LEO' | 'MEO' | 'GEO' | 'HEO' {
  if (eccentricity >= 0.25) return 'HEO';
  if (altKm < 2200) return 'LEO';
  if (altKm >= 34000 && altKm <= 37500) return 'GEO';
  return 'MEO';
}

export function propagateSatelliteState(
  omm: OmmRecord,
  satrec: satellite.SatRec,
  observer: ObserverLocation,
  date: Date,
): SatelliteState | null {
  const pv = satellite.propagate(satrec, date);
  if (!pv || !pv.position || !pv.velocity) return null;

  const gmst = satellite.gstime(date);
  const geodetic = satellite.eciToGeodetic(pv.position, gmst);
  const lat = satellite.degreesLat(geodetic.latitude);
  const lon = normalizeLongitudeDeg(satellite.degreesLong(geodetic.longitude));
  const altKm = geodetic.height;

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(altKm)) {
    return null;
  }

  const observerGd = {
    longitude: satellite.degreesToRadians(normalizeLongitudeDeg(observer.lon)),
    latitude: satellite.degreesToRadians(clampLatitudeDeg(observer.lat)),
    height: observer.altMeters / 1000,
  };

  const positionEcf = satellite.eciToEcf(pv.position, gmst);
  const look = satellite.ecfToLookAngles(observerGd, positionEcf);
  const azimuthDeg = ((satellite.radiansToDegrees(look.azimuth) % 360) + 360) % 360;
  const elevationDeg = satellite.radiansToDegrees(look.elevation);
  const slantRangeKm = look.rangeSat;

  const vx = pv.velocity.x;
  const vy = pv.velocity.y;
  const vz = pv.velocity.z;
  const speedKmS = Math.sqrt(vx * vx + vy * vy + vz * vz);
  const periodMin = omm.MEAN_MOTION > 0 ? 1440 / omm.MEAN_MOTION : 90;

  return {
    id: `sat-${omm.NORAD_CAT_ID}`,
    kind: 'satellite',
    noradId: omm.NORAD_CAT_ID,
    name: omm.OBJECT_NAME,
    cosparId: omm.OBJECT_ID,
    category: omm.CATEGORY ?? 'Active Orbit',
    orbitRegime: classifyOrbitRegime(altKm, omm.ECCENTRICITY),
    lat,
    lon,
    altKm,
    speedKmS,
    inclinationDeg: omm.INCLINATION,
    periodMin,
    azimuthDeg,
    elevationDeg,
    slantRangeKm,
    isOverhead: elevationDeg >= OVERHEAD_ELEVATION_MASK_DEG,
    omm,
  };
}

export function computeSatelliteTrack(
  satrec: satellite.SatRec,
  omm: OmmRecord,
  centerDate: Date,
  segments = 72,
): OrbitPoint[] {
  const safeSegments = Math.max(1, Math.floor(segments));
  const periodMin = omm.MEAN_MOTION > 0 ? Math.min(240, 1440 / omm.MEAN_MOTION) : 95;
  const halfSpanMs = periodMin * 0.55 * 60 * 1000;
  const startMs = centerDate.getTime() - halfSpanMs;
  const stepMs = (halfSpanMs * 2) / safeSegments;
  const points: OrbitPoint[] = [];

  for (let i = 0; i <= safeSegments; i++) {
    const t = startMs + i * stepMs;
    const d = new Date(t);
    const pv = satellite.propagate(satrec, d);
    if (!pv || !pv.position) continue;
    const gmst = satellite.gstime(d);
    const geo = satellite.eciToGeodetic(pv.position, gmst);
    const lat = satellite.degreesLat(geo.latitude);
    const lon = normalizeLongitudeDeg(satellite.degreesLong(geo.longitude));
    const altKm = geo.height;
    if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(altKm)) {
      points.push({ lat, lon, altKm, timestampMs: t });
    }
  }
  return points;
}

export function predictNextPass(
  satrec: satellite.SatRec,
  observer: ObserverLocation,
  fromDate: Date,
  minElevationDeg = OVERHEAD_ELEVATION_MASK_DEG,
  horizonHours = 18,
): PassPrediction | null {
  const observerGd = {
    longitude: satellite.degreesToRadians(normalizeLongitudeDeg(observer.lon)),
    latitude: satellite.degreesToRadians(clampLatitudeDeg(observer.lat)),
    height: observer.altMeters / 1000,
  };

  const stepMs = 30 * 1000;
  const totalSteps = Math.max(1, Math.floor((horizonHours * 3600 * 1000) / stepMs));
  const startMs = fromDate.getTime();

  let inPass = false;
  let aosTimeMs = 0;
  let aosAzimuthDeg = 0;
  let maxTimeMs = 0;
  let maxElevationDeg = -90;
  let losAzimuthDeg = 0;
  let currentlyOverhead = false;

  for (let i = 0; i <= totalSteps; i++) {
    const t = startMs + i * stepMs;
    const d = new Date(t);
    const pv = satellite.propagate(satrec, d);
    if (!pv || !pv.position) continue;

    const gmst = satellite.gstime(d);
    const ecf = satellite.eciToEcf(pv.position, gmst);
    const look = satellite.ecfToLookAngles(observerGd, ecf);
    const el = satellite.radiansToDegrees(look.elevation);
    const az = ((satellite.radiansToDegrees(look.azimuth) % 360) + 360) % 360;

    if (i === 0 && el >= minElevationDeg) {
      currentlyOverhead = true;
    }

    if (el >= minElevationDeg) {
      if (!inPass) {
        inPass = true;
        aosTimeMs = t;
        aosAzimuthDeg = az;
        maxElevationDeg = el;
        maxTimeMs = t;
      }
      if (el > maxElevationDeg) {
        maxElevationDeg = el;
        maxTimeMs = t;
      }
      losAzimuthDeg = az;
    } else if (inPass) {
      return {
        aosTimeMs,
        maxTimeMs,
        losTimeMs: t,
        maxElevationDeg,
        aosAzimuthDeg,
        losAzimuthDeg,
        currentlyOverhead,
      };
    }
  }

  if (inPass) {
    return {
      aosTimeMs,
      maxTimeMs,
      losTimeMs: startMs + totalSteps * stepMs,
      maxElevationDeg,
      aosAzimuthDeg,
      losAzimuthDeg,
      currentlyOverhead,
    };
  }

  return null;
}

/**
 * Computes unit direction vector pointing toward the Sun in our Three.js globe frame.
 */
export function getSunDirectionVec3(date: Date): [number, number, number] {
  const jd = satellite.jday(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
  );
  const sun = satellite.sunPos(jd);
  const gmst = satellite.gstime(date);
  const sunEcf = satellite.eciToEcf(sun.rsun, gmst);
  const sunGeo = satellite.eciToGeodetic(sun.rsun, gmst);
  const sunLat = satellite.degreesLat(sunGeo.latitude);
  const sunLon = normalizeLongitudeDeg(satellite.degreesLong(sunGeo.longitude));
  if (!Number.isFinite(sunLat) || !Number.isFinite(sunLon) || !Number.isFinite(sunEcf.x)) {
    return [1, 0.25, 0.5];
  }
  return latLonRadiusToVec3(sunLat, sunLon, 1);
}

export function formatCompassBearing(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const norm = ((deg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  return `${Math.round(norm).toString().padStart(3, '0')}° ${dirs[idx]}`;
}

export function formatCoord(val: number, posChar: string, negChar: string): string {
  const hemi = val >= 0 ? posChar : negChar;
  return `${Math.abs(val).toFixed(3)}° ${hemi}`;
}

export function formatRelativeTime(targetMs: number, nowMs: number): string {
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return 'Now';
  const mins = Math.floor(diffSec / 60);
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs > 0) return `in ${hrs}h ${remMins}m`;
  if (mins > 0) return `in ${mins}m`;
  return `in ${diffSec}s`;
}

/**
 * Generates smooth spherical great-circle arc points between two geodetic coordinates.
 */
export function interpolateGreatCircle(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
  altKmStart: number,
  altKmEnd: number,
  segments = 40,
  startMs = 0,
  endMs = 0,
): OrbitPoint[] {
  const safeSegments = Math.max(1, Math.floor(segments));
  const lat1 = clampLatitudeDeg(lat1Deg) * DEG2RAD;
  const lon1 = normalizeLongitudeDeg(lon1Deg) * DEG2RAD;
  const lat2 = clampLatitudeDeg(lat2Deg) * DEG2RAD;
  const lon2 = normalizeLongitudeDeg(lon2Deg) * DEG2RAD;

  const x1 = Math.cos(lat1) * Math.cos(lon1);
  const y1 = Math.cos(lat1) * Math.sin(lon1);
  const z1 = Math.sin(lat1);

  const x2 = Math.cos(lat2) * Math.cos(lon2);
  const y2 = Math.cos(lat2) * Math.sin(lon2);
  const z2 = Math.sin(lat2);

  const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
  const omega = Math.acos(dot);
  const points: OrbitPoint[] = [];

  for (let i = 0; i <= safeSegments; i++) {
    const t = i / safeSegments;
    let x: number;
    let y: number;
    let z: number;

    if (omega < 1e-5) {
      x = x1 + t * (x2 - x1);
      y = y1 + t * (y2 - y1);
      z = z1 + t * (z2 - z1);
    } else {
      const sinOmega = Math.sin(omega);
      const w1 = Math.sin((1 - t) * omega) / sinOmega;
      const w2 = Math.sin(t * omega) / sinOmega;
      x = w1 * x1 + w2 * x2;
      y = w1 * y1 + w2 * y2;
      z = w1 * z1 + w2 * z2;
    }

    const rLen = Math.sqrt(x * x + y * y + z * z) || 1;
    const lat = Math.asin(Math.max(-1, Math.min(1, z / rLen))) * RAD2DEG;
    const lon = normalizeLongitudeDeg(Math.atan2(y, x) * RAD2DEG);
    const altKm = altKmStart + (altKmEnd - altKmStart) * t;
    points.push({
      lat,
      lon,
      altKm,
      timestampMs: startMs + (endMs - startMs) * t,
    });
  }

  return points;
}

export function computePathDistanceKm(points: Array<{ lat: number; lon: number }>): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineDistanceKm(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  }
  return total;
}

/**
 * Projects a short great-circle point behind an aircraft along its reverse heading.
 */
export function projectBacktrackPoint(
  latDeg: number,
  lonDeg: number,
  trackDeg: number,
  distanceKm: number,
): { lat: number; lon: number } {
  const reverseBearingRad = (((trackDeg + 180) % 360) * Math.PI) / 180;
  const lat1 = clampLatitudeDeg(latDeg) * DEG2RAD;
  const lon1 = normalizeLongitudeDeg(lonDeg) * DEG2RAD;
  const angularDist = distanceKm / EARTH_RADIUS_KM;

  const sinLat2 =
    Math.sin(lat1) * Math.cos(angularDist) +
    Math.cos(lat1) * Math.sin(angularDist) * Math.cos(reverseBearingRad);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const y = Math.sin(reverseBearingRad) * Math.sin(angularDist) * Math.cos(lat1);
  const x = Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2);
  const lon2 = lon1 + Math.atan2(y, x);

  return {
    lat: lat2 * RAD2DEG,
    lon: normalizeLongitudeDeg(lon2 * RAD2DEG),
  };
}

/**
 * Maps satellite names/categories to canonical English Wikipedia summary titles for real imagery.
 */
export function mapSatelliteToWikiTopic(name: string, category: string): string | null {
  const upper = name.toUpperCase();
  if (upper.includes('ISS') || upper.includes('ZARYA')) return 'International_Space_Station';
  if (upper.includes('CSS') || upper.includes('TIANHE') || upper.includes('TIANGONG')) {
    return 'Tiangong_space_station';
  }
  if (upper.includes('HST') || upper.includes('HUBBLE')) return 'Hubble_Space_Telescope';
  if (upper.includes('HIMAWARI')) return 'Himawari_8';
  if (upper.includes('GOES 16') || upper.includes('GOES-16')) return 'GOES-16';
  if (upper.includes('GOES 17') || upper.includes('GOES-17') || upper.includes('GOES 18') || upper.includes('GOES-18')) {
    return 'GOES-18';
  }
  if (upper.includes('NOAA 20') || upper.includes('NOAA-20') || upper.includes('NOAA 21')) return 'NOAA-20';
  if (upper.includes('NOAA')) return 'NOAA-19';
  if (upper.includes('LANDSAT 9') || upper.includes('LANDSAT 8') || upper.includes('LANDSAT')) return 'Landsat_9';
  if (upper.includes('TERRA')) return 'Terra_(satellite)';
  if (upper.includes('AQUA')) return 'Aqua_(satellite)';
  if (upper.includes('SUOMI')) return 'Suomi_NPP';
  if (upper.includes('METOP')) return 'MetOp';
  if (upper.includes('SENTINEL-2') || upper.includes('SENTINEL 2')) return 'Sentinel-2';
  if (upper.includes('SENTINEL')) return 'Copernicus_Sentinel';
  if (upper.includes('SWOT')) return 'Surface_Water_and_Ocean_Topography';
  if (upper.includes('CRYOSAT')) return 'CryoSat-2';
  if (upper.includes('FERMI')) return 'Fermi_Gamma-ray_Space_Telescope';
  if (upper.includes('SWIFT')) return 'Neil_Gehrels_Swift_Observatory';
  if (upper.includes('CHANDRA')) return 'Chandra_X-ray_Observatory';
  if (upper.includes('STARLINK')) return 'Starlink';
  if (upper.includes('IRIDIUM')) return 'Iridium_satellite_constellation';
  if (upper.includes('ONEWEB')) return 'Eutelsat_OneWeb';
  if (upper.includes('TDRS')) return 'Tracking_and_Data_Relay_Satellite';
  if (upper.includes('GPS') || upper.includes('NAVSTAR')) return 'Global_Positioning_System';
  if (upper.includes('GALILEO') || upper.includes('GSAT')) return 'Galileo_(satellite_navigation)';
  if (upper.includes('GLONASS') || upper.includes('COSMOS')) return 'GLONASS';
  if (upper.includes('BEIDOU')) return 'BeiDou';

  if (category === 'Space Station') return 'International_Space_Station';
  if (category === 'Navigation') return 'Global_Positioning_System';
  if (category === 'Weather') return 'Weather_satellite';
  if (category === 'Observatory') return 'Space_telescope';
  if (category === 'Earth Observation') return 'Earth_observation_satellite';
  if (category === 'Communications') return 'Communications_satellite';
  return 'Artificial_satellite';
}
