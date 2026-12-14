export type TargetKind = 'satellite' | 'aircraft';

export type FilterMode = 'all' | 'satellite' | 'aircraft' | 'overhead';

export type SortMode = 'elevation' | 'distance' | 'altitude';

export type CameraPreset = 'global' | 'mysky' | 'zenith' | 'target';

export type LocationSource = 'gps' | 'preset' | 'manual';

export interface ObserverLocation {
  lat: number;
  lon: number;
  altMeters: number;
  label: string;
  source: LocationSource;
  accuracyMeters?: number;
}

export interface OmmRecord {
  OBJECT_NAME: string;
  OBJECT_ID: string;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  EPHEMERIS_TYPE?: number;
  CLASSIFICATION_TYPE?: string;
  NORAD_CAT_ID: number;
  ELEMENT_SET_NO?: number;
  REV_AT_EPOCH?: number;
  BSTAR: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
  CATEGORY?: string;
  TLE_LINE1?: string;
  TLE_LINE2?: string;
}

export interface SatelliteState {
  id: string;
  kind: 'satellite';
  noradId: number;
  name: string;
  cosparId: string;
  category: string;
  orbitRegime: 'LEO' | 'MEO' | 'GEO' | 'HEO';
  lat: number;
  lon: number;
  altKm: number;
  speedKmS: number;
  inclinationDeg: number;
  periodMin: number;
  azimuthDeg: number;
  elevationDeg: number;
  slantRangeKm: number;
  isOverhead: boolean;
  omm: OmmRecord;
}

export interface RawAircraftRecord {
  hex: string;
  callsign: string;
  registration?: string;
  aircraftType?: string;
  operator?: string;
  lat: number;
  lon: number;
  altFt: number;
  groundSpeedKts: number;
  trackDeg: number;
  vertRateFpm: number;
  squawk?: string;
  category?: string;
}

export interface AircraftState extends RawAircraftRecord {
  id: string;
  kind: 'aircraft';
  altKm: number;
  speedKmS: number;
  azimuthDeg: number;
  elevationDeg: number;
  slantRangeKm: number;
  groundRangeKm: number;
  isOverhead: boolean;
}

export type SkyTarget = SatelliteState | AircraftState;

export interface OrbitPoint {
  lat: number;
  lon: number;
  altKm: number;
  timestampMs: number;
}

export interface PassPrediction {
  aosTimeMs: number;
  maxTimeMs: number;
  losTimeMs: number;
  maxElevationDeg: number;
  aosAzimuthDeg: number;
  losAzimuthDeg: number;
  currentlyOverhead: boolean;
}

export interface FeedStatus {
  satSource: 'celestrak' | 'tle-api' | 'catalog' | 'loading';
  satCount: number;
  satUpdatedAt: number | null;
  adsbSource: 'adsb.lol' | 'adsb.fi' | 'airplanes.live' | 'opensky' | 'sample' | 'unavailable' | 'loading';
  adsbCount: number;
  adsbUpdatedAt: number | null;
  adsbError?: string;
}

export interface FlightAirportInfo {
  code: string;
  icaoCode?: string;
  iataCode?: string;
  name: string;
  municipality?: string;
  country?: string;
  lat: number;
  lon: number;
}

export interface FlightRouteInfo {
  callsign: string;
  airlineName?: string;
  origin: FlightAirportInfo;
  destination: FlightAirportInfo;
}

export interface TargetMediaInfo {
  imageUrl: string | null;
  imageAlt: string;
  attribution?: string;
  sourceUrl?: string;
  aircraftDetails?: {
    manufacturer?: string;
    model?: string;
    registration?: string;
    owner?: string;
    country?: string;
  };
  route?: FlightRouteInfo | null;
  summary?: string;
}

export interface FlightVisualizationData {
  traveledArc: OrbitPoint[];
  remainingArc: OrbitPoint[];
  observedTrail: OrbitPoint[];
  observedDistanceKm: number;
  routeTraveledKm: number | null;
  routeTotalKm: number | null;
  origin?: FlightAirportInfo;
  destination?: FlightAirportInfo;
  isEstimatedBacktrack: boolean;
}

export interface AircraftTrailSegment {
  id: string;
  points: OrbitPoint[];
  altFt: number;
  isOverhead: boolean;
}

