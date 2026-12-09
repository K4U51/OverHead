import test from 'node:test';
import assert from 'node:assert/strict';
import { FALLBACK_OMM_CATALOG } from '../data/fallbackSatellites';
import {
  categorizeOmm,
  computeBoundingBox,
  mergeCelesTrakGroups,
  normalizeAdsbLolRecords,
  normalizeOpenSkyStates,
} from './feedNormalizers';

test('categorizeOmm classifies satellite missions cleanly', () => {
  assert.equal(categorizeOmm('ISS (ZARYA)'), 'Space Station');
  assert.equal(categorizeOmm('NOAA 20'), 'Weather');
  assert.equal(categorizeOmm('GPS BIIR-2'), 'Navigation');
  assert.equal(categorizeOmm('HST'), 'Observatory');
  assert.equal(categorizeOmm('STARLINK-1234'), 'Communications');
  assert.equal(categorizeOmm('CUSTOM', 'Weather'), 'Weather');
});

test('mergeCelesTrakGroups merges unique NORAD IDs and preserves fallback stations', () => {
  const sampleRows = FALLBACK_OMM_CATALOG.slice(0, 18);
  const merged = mergeCelesTrakGroups(
    [{ rows: sampleRows, limit: 20 }],
    FALLBACK_OMM_CATALOG,
    240,
  );
  assert.ok(merged !== null);
  assert.ok(merged.length >= FALLBACK_OMM_CATALOG.length);

  const tooSmall = mergeCelesTrakGroups(
    [{ rows: sampleRows.slice(0, 5), limit: 20 }],
    FALLBACK_OMM_CATALOG,
  );
  assert.equal(tooSmall, null);
});

test('normalizeAdsbLolRecords normalizes valid aircraft and filters invalid rows', () => {
  const result = normalizeAdsbLolRecords({
    ac: [
      {
        hex: 'a12345',
        flight: 'UAL482 ',
        r: 'N123UA',
        t: 'B738',
        lat: 37.8,
        lon: -122.4,
        alt_baro: 32000,
        gs: 450,
        track: -15,
        baro_rate: 1200,
        squawk: '1200',
      },
      {
        hex: 'BADROW',
        lat: 'not-a-number',
        lon: 10,
      },
    ],
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].hex, 'A12345');
  assert.equal(result[0].callsign, 'UAL482');
  assert.equal(result[0].trackDeg, 345);
  assert.equal(result[0].altFt, 32000);

  const adsbFiResult = normalizeAdsbLolRecords({
    aircraft: [
      {
        hex: 'a2b8db',
        flight: 'UAL869 ',
        r: 'N2748U',
        t: 'B77W',
        lat: 37.6,
        lon: -122.3,
        alt_baro: 29025,
        gs: 485.4,
        track: 246.44,
        baro_rate: 896,
      },
    ],
  });
  assert.equal(adsbFiResult.length, 1);
  assert.equal(adsbFiResult[0].callsign, 'UAL869');
});

test('normalizeOpenSkyStates converts metric OpenSky arrays to aviation units', () => {
  const bbox = computeBoundingBox(37.7749, -122.4194, 150);
  assert.ok(Number(bbox.lamax) > Number(bbox.lamin));

  const result = normalizeOpenSkyStates({
    states: [
      ['ab1234', 'DAL123  ', 'US', 0, 0, -122.4, 37.8, 10000, false, 230, 90, 5, null, 10050, '4211'],
    ],
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].hex, 'AB1234');
  assert.equal(result[0].callsign, 'DAL123');
  assert.ok(result[0].altFt > 32000 && result[0].altFt < 33000);
  assert.ok(result[0].groundSpeedKts > 440 && result[0].groundSpeedKts < 455);
});
