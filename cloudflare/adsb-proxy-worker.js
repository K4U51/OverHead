/**
 * Optional zero-cost Cloudflare Worker proxy for GitHub Pages deployments.
 *
 * Deploy at https://dash.cloudflare.com -> Workers & Pages -> Create Worker,
 * paste this file, Deploy, then set GitHub Repo Variable:
 *   VITE_API_BASE = https://<your-worker>.<your-subdomain>.workers.dev
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function normalizeAdsbList(payload, limit = 160) {
  const list = Array.isArray(payload?.ac)
    ? payload.ac
    : Array.isArray(payload?.aircraft)
      ? payload.aircraft
      : [];
  const out = [];
  for (const ac of list) {
    const lat = Number(ac.lat);
    const lon = Number(ac.lon);
    const hex = String(ac.hex ?? '').trim().toUpperCase();
    if (!hex || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const rawAlt = ac.alt_baro === 'ground' ? 0 : Number(ac.alt_baro ?? ac.alt_geom ?? 0);
    const altFt = Number.isFinite(rawAlt) ? Math.max(0, rawAlt) : 0;
    const gs = Number(ac.gs ?? 0);
    const track = Number(ac.track ?? 0);
    const vert = Number(ac.baro_rate ?? ac.geom_rate ?? 0);
    out.push({
      hex,
      callsign: String(ac.flight ?? ac.r ?? hex).trim() || hex,
      registration: typeof ac.r === 'string' ? ac.r.trim() : undefined,
      aircraftType: typeof ac.t === 'string' ? ac.t.trim() : undefined,
      operator: typeof ac.ownOp === 'string' ? ac.ownOp.trim() : undefined,
      lat,
      lon,
      altFt,
      groundSpeedKts: Number.isFinite(gs) ? gs : 0,
      trackDeg: Number.isFinite(track) ? ((track % 360) + 360) % 360 : 0,
      vertRateFpm: Number.isFinite(vert) ? vert : 0,
      squawk: typeof ac.squawk === 'string' ? ac.squawk : undefined,
      category: typeof ac.category === 'string' ? ac.category : undefined,
    });
  }
  return out.slice(0, limit);
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '') {
      return jsonResponse({
        ok: true,
        service: 'OverHead ADS-B Proxy',
        endpoints: ['/api/health', '/api/adsb?lat=37.7749&lon=-122.4194&dist=160', '/api/aircraft-media'],
      });
    }

    if (url.pathname === '/api/health') {
      return jsonResponse({ ok: true, timestamp: Date.now() });
    }

    if (url.pathname === '/api/adsb') {
      const lat = Number(url.searchParams.get('lat'));
      const lon = Number(url.searchParams.get('lon'));
      const dist = Math.min(250, Math.max(25, Number(url.searchParams.get('dist') ?? 160) || 160));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return jsonResponse({ error: 'Valid lat and lon are required.' }, 400);
      }

      const endpoints = [
        { source: 'adsb.lol', href: `https://api.adsb.lol/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(dist)}` },
        { source: 'adsb.fi', href: `https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(dist)}` },
      ];

      try {
        const result = await Promise.any(
          endpoints.map(async (ep) => {
            const res = await fetch(ep.href, { headers: { Accept: 'application/json' } });
            if (!res.ok) throw new Error(`${ep.source} HTTP ${res.status}`);
            const data = await res.json();
            return { source: ep.source, fetchedAt: Date.now(), aircraft: normalizeAdsbList(data) };
          }),
        );
        return jsonResponse(result);
      } catch (err) {
        return jsonResponse({
          source: 'unavailable',
          fetchedAt: Date.now(),
          aircraft: [],
          error: err instanceof Error ? err.message : 'ADS-B upstream unavailable',
        });
      }
    }

    if (url.pathname === '/api/aircraft-media') {
      const hex = String(url.searchParams.get('hex') ?? '').trim().toUpperCase();
      const callsign = String(url.searchParams.get('callsign') ?? '').trim().toUpperCase();
      if (!/^[0-9A-F]{4,8}$/.test(hex)) {
        return jsonResponse({ error: 'Valid hex is required.' }, 400);
      }
      const [ps, ac, route] = await Promise.all([
        fetch(`https://api.planespotters.net/pub/photos/hex/${encodeURIComponent(hex)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(hex)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        callsign ? fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null),
      ]);
      const photo = ps?.photos?.[0];
      const info = ac?.response?.aircraft;
      const fr = route?.response?.flightroute;
      const normalizeAp = (ap) => {
        if (!ap) return null;
        const lat = Number(ap.latitude ?? ap.lat);
        const lon = Number(ap.longitude ?? ap.lon);
        const code = ap.iata_code || ap.icao_code || ap.code;
        if (!code || !ap.name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        return {
          code,
          iataCode: ap.iata_code,
          icaoCode: ap.icao_code,
          name: ap.name,
          municipality: ap.municipality,
          country: ap.country_name || ap.country,
          lat,
          lon,
        };
      };
      const origin = normalizeAp(fr?.origin);
      const destination = normalizeAp(fr?.destination);
      return jsonResponse({
        imageUrl: photo?.thumbnail_large?.src ?? photo?.thumbnail?.src ?? info?.url_photo_thumbnail ?? info?.url_photo ?? null,
        imageAlt: `${callsign || hex} aircraft`,
        attribution: photo?.photographer ? `Photo by ${photo.photographer} via Planespotters.net` : undefined,
        sourceUrl: photo?.link,
        aircraftDetails: info
          ? {
              manufacturer: info.manufacturer,
              model: info.type,
              registration: info.registration,
              owner: info.registered_owner,
              country: info.registered_owner_country_name,
            }
          : undefined,
        route: origin && destination ? { callsign: fr?.callsign || callsign, origin, destination } : null,
      });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  },
};
