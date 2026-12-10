import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAircraftMediaInfo,
  isLikelyFlightCallsign,
  mapAircraftTypeToWikiTopic,
  normalizeBackendMediaResponse,
  parseAirport,
} from './mediaParsers';

test('isLikelyFlightCallsign identifies airline callsigns and excludes hex codes', () => {
  assert.equal(isLikelyFlightCallsign('UAL421', 'A12345'), true);
  assert.equal(isLikelyFlightCallsign('SWA12A', 'A12345'), true);
  assert.equal(isLikelyFlightCallsign('N12345', 'N12345'), false);
  assert.equal(isLikelyFlightCallsign('A496D6', 'A496D6'), false);
});

test('parseAirport validates required coordinates and codes', () => {
  const airport = parseAirport({
    iata_code: 'SFO',
    icao_code: 'KSFO',
    name: 'San Francisco International Airport',
    municipality: 'San Francisco',
    country_name: 'United States',
    latitude: 37.6189,
    longitude: -122.375,
  });
  assert.ok(airport);
  assert.equal(airport.code, 'SFO');
  assert.equal(airport.lat, 37.6189);
  assert.equal(parseAirport({ name: 'Missing coords' }), null);
});

test('buildAircraftMediaInfo prefers Planespotters photo and builds route info', () => {
  const info = buildAircraftMediaInfo({
    cleanHex: 'A2B8DB',
    cleanCall: 'UAL888',
    psData: {
      photos: [
        {
          thumbnail_large: { src: 'https://cdn.planespotters.net/test.jpg' },
          link: 'https://www.planespotters.net/photo/1',
          photographer: 'Jane Doe',
        },
      ],
    },
    adsbAircraftData: {
      response: {
        aircraft: {
          manufacturer: 'Boeing',
          type: '777-300ER',
          registration: 'N2749U',
          registered_owner: 'United Airlines',
          url_photo_thumbnail: 'https://airport-data.com/fallback.jpg',
        },
      },
    },
    adsbRouteData: {
      response: {
        flightroute: {
          callsign: 'UAL888',
          airline: { name: 'United Airlines' },
          origin: {
            iata_code: 'PEK',
            name: 'Beijing Capital',
            latitude: 40.0799,
            longitude: 116.6031,
          },
          destination: {
            iata_code: 'SFO',
            name: 'San Francisco',
            latitude: 37.6189,
            longitude: -122.375,
          },
        },
      },
    },
  });

  assert.equal(info.imageUrl, 'https://cdn.planespotters.net/test.jpg');
  assert.equal(info.attribution, 'Photo by Jane Doe · Planespotters');
  assert.equal(info.aircraftDetails?.manufacturer, 'Boeing');
  assert.equal(info.route?.origin.code, 'PEK');
  assert.equal(info.route?.destination.code, 'SFO');
});

test('mapAircraftTypeToWikiTopic resolves ICAO codes and model names cleanly', () => {
  assert.equal(mapAircraftTypeToWikiTopic('B738'), 'Boeing_737_Next_Generation');
  assert.equal(mapAircraftTypeToWikiTopic('A21N'), 'Airbus_A321');
  assert.equal(mapAircraftTypeToWikiTopic(undefined, 'Boeing', '787-9'), 'Boeing_787_Dreamliner');
  assert.equal(mapAircraftTypeToWikiTopic('UNKNOWN'), 'Commercial_aircraft');
});

test('normalizeBackendMediaResponse coerces raw latitude/longitude airport objects to finite lat/lon/code', () => {
  const normalized = normalizeBackendMediaResponse(
    {
      imageUrl: null,
      imageAlt: 'UAL1372 aircraft',
      route: {
        callsign: 'UAL1372',
        origin: {
          iata_code: 'SFO',
          name: 'San Francisco International Airport',
          municipality: 'San Francisco',
          latitude: 37.6189,
          longitude: -122.375,
        },
        destination: {
          iata_code: 'LAS',
          name: 'Harry Reid International Airport',
          municipality: 'Las Vegas',
          latitude: 36.0801,
          longitude: -115.1522,
        },
      },
    },
    'A62825',
    'UAL1372',
  );

  assert.ok(normalized?.route);
  assert.equal(normalized.route.origin.code, 'SFO');
  assert.equal(normalized.route.origin.lat, 37.6189);
  assert.equal(normalized.route.destination.code, 'LAS');
  assert.equal(normalized.route.destination.lon, -115.1522);
});

