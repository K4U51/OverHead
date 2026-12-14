import test from 'node:test';
import assert from 'node:assert/strict';
import { FALLBACK_OMM_CATALOG } from '../data/fallbackSatellites';
import {
  altKmToGlobeRadius,
  AIRCRAFT_ALTITUDE_BANDS,
  buildSatRec,
  computeLookAnglesFromGeodetic,
  computePathDistanceKm,
  computeSatelliteTrack,
  enrichAircraftState,
  formatCompassBearing,
  getAircraftAltitudeBand,
  interpolateGreatCircle,
  latLonRadiusToVec3,
  mapSatelliteToWikiTopic,
  predictNextPass,
  projectBacktrackPoint,
  propagateSatelliteState,
} from './skyMath';
import type { ObserverLocation } from '../types/sky';

const SAN_FRANCISCO: ObserverLocation = {
  lat: 37.7749,
  lon: -122.4194,
  altMeters: 20,
  label: 'San Francisco, CA',
  source: 'preset',
};

test('latLonRadiusToVec3 aligns Prime Meridian, Poles, and East Hemisphere with SphereGeometry UVs', () => {
  const [x0, y0, z0] = latLonRadiusToVec3(0, 0, 1);
  assert.ok(Math.abs(x0 - 1) < 1e-6);
  assert.ok(Math.abs(y0) < 1e-6);
  assert.ok(Math.abs(z0) < 1e-6);

  const [xn, yn, zn] = latLonRadiusToVec3(90, 0, 1);
  assert.ok(Math.abs(xn) < 1e-6);
  assert.ok(Math.abs(yn - 1) < 1e-6);
  assert.ok(Math.abs(zn) < 1e-6);

  const [xe, ye, ze] = latLonRadiusToVec3(0, 90, 1);
  assert.ok(Math.abs(xe) < 1e-6);
  assert.ok(Math.abs(ye) < 1e-6);
  assert.ok(Math.abs(ze + 1) < 1e-6);
});

test('computeLookAnglesFromGeodetic computes zenith overhead and cardinal bearings accurately', () => {
  const zenith = computeLookAnglesFromGeodetic(37.7749, -122.4194, 0, 37.7749, -122.4194, 10);
  assert.ok(zenith.elevationDeg > 89.5, `Expected ~90 deg elevation, got ${zenith.elevationDeg}`);
  assert.ok(Math.abs(zenith.slantRangeKm - 10) < 0.05);

  // Target due north (~1 deg north at 35,000 ft ~ 10.67 km)
  const northTarget = computeLookAnglesFromGeodetic(37.0, -122.0, 0, 38.0, -122.0, 10.668);
  assert.ok(northTarget.azimuthDeg < 5 || northTarget.azimuthDeg > 355);
  assert.ok(northTarget.elevationDeg > 0 && northTarget.elevationDeg < 15);
  assert.ok(northTarget.groundRangeKm > 100 && northTarget.groundRangeKm < 120);
});

test('propagateSatelliteState propagates ISS SGP4 state and orbit arc', () => {
  const iss = FALLBACK_OMM_CATALOG[0];
  const satrec = buildSatRec(iss);
  const now = new Date('2026-12-09T15:00:00Z');

  const state = propagateSatelliteState(iss, satrec, SAN_FRANCISCO, now);
  assert.ok(state !== null, 'ISS propagation must succeed');
  assert.equal(state.noradId, 25544);
  assert.ok(state.altKm > 380 && state.altKm < 460, `ISS altitude out of LEO band: ${state.altKm}`);
  assert.ok(state.speedKmS > 7.4 && state.speedKmS < 7.9, `ISS orbital speed unexpected: ${state.speedKmS}`);
  assert.equal(state.orbitRegime, 'LEO');

  const track = computeSatelliteTrack(satrec, iss, now, 36);
  assert.equal(track.length, 37);
});

test('predictNextPass finds upcoming pass for ISS over San Francisco', () => {
  const iss = FALLBACK_OMM_CATALOG[0];
  const satrec = buildSatRec(iss);
  const now = new Date('2026-12-09T15:00:00Z');
  const pass = predictNextPass(satrec, SAN_FRANCISCO, now, 5, 24);
  assert.ok(pass !== null, 'ISS (51.6 deg inc) should pass over 37.7N within 24h');
  assert.ok(pass.maxElevationDeg >= 5);
  assert.ok(pass.losTimeMs > pass.aosTimeMs);
});

test('enrichAircraftState and formatting helpers produce valid telemetry', () => {
  const ac = enrichAircraftState(
    {
      hex: 'A12345',
      callsign: 'UAL482',
      aircraftType: 'B738',
      lat: 37.85,
      lon: -122.35,
      altFt: 32000,
      groundSpeedKts: 450,
      trackDeg: 85,
      vertRateFpm: 0,
    },
    SAN_FRANCISCO,
  );
  assert.equal(ac.isOverhead, true);
  assert.ok(ac.elevationDeg > 30);
  assert.equal(formatCompassBearing(45), '045° NE');
  assert.ok(altKmToGlobeRadius(420, 'satellite', 1) > altKmToGlobeRadius(10, 'aircraft', 1));
});

test('interpolateGreatCircle, computePathDistanceKm, projectBacktrackPoint, and mapSatelliteToWikiTopic', () => {
  const arc = interpolateGreatCircle(37.619, -122.375, 35.553, 139.781, 0.5, 10.5, 20);
  assert.equal(arc.length, 21);
  assert.ok(Math.abs(arc[0].lat - 37.619) < 0.01);
  assert.ok(Math.abs(arc[20].lat - 35.553) < 0.01);

  const dist = computePathDistanceKm(arc);
  assert.ok(dist > 8000 && dist < 8600, `Expected SFO->HND ~8280 km, got ${dist}`);

  const back = projectBacktrackPoint(37.7749, -122.4194, 90, 50);
  assert.ok(back.lon < -122.4194, 'Flying east (90) means backtrack point lies west');

  assert.equal(mapSatelliteToWikiTopic('ISS (ZARYA)', 'Space Station'), 'International_Space_Station');
  assert.equal(mapSatelliteToWikiTopic('GPS BIIR-11', 'Navigation'), 'Global_Positioning_System');
});

test('getAircraftAltitudeBand classifies aircraft heights into distinct color bands', () => {
  assert.equal(AIRCRAFT_ALTITUDE_BANDS.length, 5);
  assert.equal(getAircraftAltitudeBand(0).id, 'ground');
  assert.equal(getAircraftAltitudeBand(-50).id, 'ground');
  assert.equal(getAircraftAltitudeBand(Number.NaN).id, 'ground');
  assert.equal(getAircraftAltitudeBand(4500).id, 'low');
  assert.equal(getAircraftAltitudeBand(18500).id, 'mid');
  assert.equal(getAircraftAltitudeBand(31000).id, 'high');
  assert.equal(getAircraftAltitudeBand(38000).id, 'cruise');

  const uniqueHexes = new Set(AIRCRAFT_ALTITUDE_BANDS.map((b) => b.colorHex));
  assert.equal(uniqueHexes.size, 5);
});
