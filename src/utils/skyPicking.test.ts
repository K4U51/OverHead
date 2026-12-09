import test from 'node:test';
import assert from 'node:assert/strict';
import { isOccludedByEarth, pickClosestTargetOnScreen } from './skyPicking';

test('isOccludedByEarth detects targets behind the Earth limb', () => {
  // Camera at +Z = 2.0 looking toward origin
  assert.equal(isOccludedByEarth([0, 0, 2], [0, 0, 1.05]), false); // Front side
  assert.equal(isOccludedByEarth([0, 0, 2], [1.2, 0, 0]), false); // Limb off to the side
  assert.equal(isOccludedByEarth([0, 0, 2], [0, 0, -1.05]), true); // Directly behind Earth
});

test('pickClosestTargetOnScreen picks nearest un-occluded target within hit radius', () => {
  const hit = pickClosestTargetOnScreen(
    200,
    150,
    [0, 0, 2],
    [
      {
        id: 'sat-occluded',
        kind: 'satellite',
        worldPos: [0, 0, -1.1],
        screenX: 201,
        screenY: 150,
        ndcZ: 0.5,
      },
      {
        id: 'adsb-A1',
        kind: 'aircraft',
        worldPos: [0.1, 0.1, 1.02],
        screenX: 212,
        screenY: 154,
        ndcZ: 0.2,
      },
      {
        id: 'sat-25544',
        kind: 'satellite',
        worldPos: [0.3, 0.2, 1.06],
        screenX: 260,
        screenY: 190,
        ndcZ: 0.3,
      },
    ],
    28,
  );

  assert.ok(hit);
  assert.equal(hit.id, 'adsb-A1');
});

test('pickClosestTargetOnScreen returns null when click is outside hit radius', () => {
  const miss = pickClosestTargetOnScreen(
    100,
    100,
    [0, 0, 2],
    [
      {
        id: 'adsb-A1',
        kind: 'aircraft',
        worldPos: [0.1, 0.1, 1.02],
        screenX: 145,
        screenY: 100,
        ndcZ: 0.2,
      },
    ],
    28,
  );

  assert.equal(miss, null);
});
