import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as satellite from 'satellite.js';
import { GlobeViewport } from './components/GlobeViewport';
import { HeaderBar } from './components/HeaderBar';
import { CITY_PRESETS, SkyInspector, type CityPreset } from './components/SkyInspector';
import { FALLBACK_OMM_CATALOG } from './data/fallbackSatellites';
import type {
  AircraftState,
  AircraftTrailSegment,
  CameraPreset,
  FeedStatus,
  FilterMode,
  FlightVisualizationData,
  ObserverLocation,
  OmmRecord,
  OrbitPoint,
  PassPrediction,
  RawAircraftRecord,
  SatelliteState,
  SkyTarget,
  SortMode,
  TargetMediaInfo,
} from './types/sky';
import { fetchAdsbClient, fetchSatellitesClient } from './services/skyFeeds';
import { fetchAircraftMediaAndRoute, fetchSatelliteMedia } from './services/targetMedia';
import {
  buildSatRec,
  computePathDistanceKm,
  computeSatelliteTrack,
  enrichAircraftState,
  haversineDistanceKm,
  interpolateGreatCircle,
  predictNextPass,
  projectBacktrackPoint,
  propagateSatelliteState,
} from './utils/skyMath';

interface SatRecordBundle {
  omm: OmmRecord;
  satrec: satellite.SatRec;
}

const DEFAULT_OBSERVER: ObserverLocation = {
  lat: CITY_PRESETS[0].lat,
  lon: CITY_PRESETS[0].lon,
  altMeters: 20,
  label: CITY_PRESETS[0].label,
  source: 'preset',
};

function deadReckonAircraft(raw: RawAircraftRecord, elapsedSec: number): RawAircraftRecord {
  if (elapsedSec <= 0 || elapsedSec > 20 || raw.groundSpeedKts <= 10 || raw.altFt <= 100) {
    return raw;
  }
  // 1 knot = 0.000514444 km/s; 1 deg lat ≈ 111.32 km
  const distKm = raw.groundSpeedKts * 0.000514444 * elapsedSec;
  const hdgRad = (raw.trackDeg * Math.PI) / 180;
  const dLat = (distKm * Math.cos(hdgRad)) / 111.32;
  const cosLat = Math.max(0.15, Math.cos((raw.lat * Math.PI) / 180));
  const dLon = (distKm * Math.sin(hdgRad)) / (111.32 * cosLat);

  return {
    ...raw,
    lat: Math.max(-89.9, Math.min(89.9, raw.lat + dLat)),
    lon: ((raw.lon + dLon + 540) % 360) - 180,
  };
}

export default function App() {
  const [observer, setObserver] = useState<ObserverLocation>(DEFAULT_OBSERVER);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const [filterMode, setFilterMode] = useState<FilterMode>('overhead');
  const [sortMode, setSortMode] = useState<SortMode>('elevation');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('mysky');
  const [cameraRequestNonce, setCameraRequestNonce] = useState(0);

  const [satBundles, setSatBundles] = useState<SatRecordBundle[]>(() =>
    FALLBACK_OMM_CATALOG.map((omm) => ({ omm, satrec: buildSatRec(omm) })),
  );
  const [rawAircraft, setRawAircraft] = useState<RawAircraftRecord[]>([]);
  const [adsbSnapshotMs, setAdsbSnapshotMs] = useState<number>(Date.now());

  const [feedStatus, setFeedStatus] = useState<FeedStatus>({
    satSource: 'catalog',
    satCount: FALLBACK_OMM_CATALOG.length,
    satUpdatedAt: Date.now(),
    adsbSource: 'loading',
    adsbCount: 0,
    adsbUpdatedAt: null,
  });

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const watchIdRef = useRef<number | null>(null);
  const rawAircraftCountRef = useRef<number>(0);
  const flightTrailsRef = useRef<Map<string, OrbitPoint[]>>(new Map());
  const [trailsVersion, setTrailsVersion] = useState(0);
  const [selectedMedia, setSelectedMedia] = useState<TargetMediaInfo | null>(null);
  const [selectedMediaLoading, setSelectedMediaLoading] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  // Fetch live CelesTrak open-source orbital elements (backend proxy or direct browser CORS)
  useEffect(() => {
    let active = true;
    fetchSatellitesClient()
      .then((data) => {
        if (!active || !data.satellites.length) return;
        const bundles: SatRecordBundle[] = [];
        for (const omm of data.satellites) {
          try {
            bundles.push({ omm, satrec: buildSatRec(omm) });
          } catch {
            // Skip malformed OMM entries
          }
        }
        if (bundles.length > 0) {
          setSatBundles(bundles);
          setFeedStatus((prev) => ({
            ...prev,
            satSource: data.source,
            satCount: bundles.length,
            satUpdatedAt: data.fetchedAt,
          }));
        }
      })
      .catch(() => {
        // Keep curated fallback catalog active
      });

    return () => {
      active = false;
    };
  }, []);

  const lastAdsbCoordRef = useRef<{ lat: number; lon: number } | null>(null);

  // Fetch live ADS-B aircraft around observer location & accumulate live flight trails
  const fetchAdsb = useCallback(async (lat: number, lon: number) => {
    setFeedStatus((prev) => ({ ...prev, adsbSource: prev.adsbCount === 0 ? 'loading' : prev.adsbSource }));
    const prevCoord = lastAdsbCoordRef.current;
    const sameArea =
      prevCoord !== null && haversineDistanceKm(prevCoord.lat, prevCoord.lon, lat, lon) < 25;

    try {
      const data = await fetchAdsbClient(lat, lon, 160);
      if (data.source === 'unavailable' && sameArea && rawAircraftCountRef.current > 0) {
        setFeedStatus((prev) => ({
          ...prev,
          adsbError: data.error,
        }));
        return;
      }

      const snapMs = Date.now();
      const trails = flightTrailsRef.current;

      for (const ac of data.aircraft) {
        const key = `adsb-${ac.hex}`;
        const altKm = ac.altFt * 0.0003048;
        const pts = trails.get(key) ?? [];
        const last = pts[pts.length - 1];
        const movedKm = last ? haversineDistanceKm(last.lat, last.lon, ac.lat, ac.lon) : Infinity;
        if (!last || movedKm >= 0.08 || snapMs - last.timestampMs >= 20000) {
          const nextPts = [...pts, { lat: ac.lat, lon: ac.lon, altKm, timestampMs: snapMs }];
          if (nextPts.length > 120) nextPts.shift();
          trails.set(key, nextPts);
        }
      }

      // Prune trails unseen for > 15 minutes
      for (const [k, pts] of trails.entries()) {
        const last = pts[pts.length - 1];
        if (!last || snapMs - last.timestampMs > 15 * 60 * 1000) {
          trails.delete(k);
        }
      }

      lastAdsbCoordRef.current = { lat, lon };
      setTrailsVersion((v) => v + 1);
      rawAircraftCountRef.current = data.aircraft.length;
      setRawAircraft(data.aircraft);
      setAdsbSnapshotMs(snapMs);
      setFeedStatus((prev) => ({
        ...prev,
        adsbSource: data.source,
        adsbCount: data.aircraft.length,
        adsbUpdatedAt: data.fetchedAt,
        adsbError: data.error,
      }));
    } catch (err) {
      setFeedStatus((prev) => ({
        ...prev,
        adsbSource: sameArea && rawAircraftCountRef.current > 0 ? prev.adsbSource : 'unavailable',
        adsbError: err instanceof Error ? err.message : 'Unable to reach ADS-B feed',
      }));
    }
  }, []);

  // Poll ADS-B every 15s and whenever observer location changes meaningfully
  useEffect(() => {
    let active = true;
    let retryTimer: number | null = null;

    const run = async () => {
      await fetchAdsb(observer.lat, observer.lon);
    };
    run().then(() => {
      if (!active) return;
      retryTimer = window.setTimeout(() => {
        if (active && rawAircraftCountRef.current === 0) {
          fetchAdsb(observer.lat, observer.lon);
        }
      }, 2500);
    });

    const interval = window.setInterval(() => {
      fetchAdsb(observer.lat, observer.lon);
    }, 15000);
    return () => {
      active = false;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.clearInterval(interval);
    };
  }, [observer.lat, observer.lon, fetchAdsb]);

  // Real-time 1Hz orbital propagation clock
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Request phone/browser GPS
  const requestGps = useCallback((silent = false) => {
    if (!('geolocation' in navigator)) {
      if (!silent) setGpsError('Geolocation is not supported by this browser.');
      return;
    }
    if (!silent) {
      setGpsLoading(true);
      setGpsError(null);
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsLoading(false);
        setGpsError(null);
        setObserver({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          altMeters: pos.coords.altitude ?? 15,
          label: 'Local Device GPS',
          source: 'gps',
          accuracyMeters: pos.coords.accuracy,
        });
        setCameraPreset('mysky');
        setCameraRequestNonce((n) => n + 1);

        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current);
        }
        watchIdRef.current = navigator.geolocation.watchPosition(
          (watchPos) => {
            setObserver((prev) => {
              if (prev.source !== 'gps') return prev;
              return {
                lat: watchPos.coords.latitude,
                lon: watchPos.coords.longitude,
                altMeters: watchPos.coords.altitude ?? prev.altMeters,
                label: 'Local Device GPS',
                source: 'gps',
                accuracyMeters: watchPos.coords.accuracy,
              };
            });
          },
          () => {
            // Keep last valid GPS coordinates on transient watch error
          },
          { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 },
        );
      },
      (err) => {
        setGpsLoading(false);
        if (!silent) {
          if (err.code === err.PERMISSION_DENIED) {
            setGpsError('GPS permission denied. Select a city or enter coordinates below.');
          } else {
            setGpsError('Could not acquire GPS fix. Using selected location.');
          }
        }
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 },
    );
  }, []);

  // Silently adopt GPS on load only if permission was already granted on phone
  useEffect(() => {
    if ('permissions' in navigator && typeof navigator.permissions.query === 'function') {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((status) => {
          if (status.state === 'granted') {
            requestGps(true);
          }
        })
        .catch(() => {});
    }
    return () => {
      if (watchIdRef.current !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, [requestGps]);

  const handleSelectPreset = useCallback((preset: CityPreset) => {
    if (watchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setGpsError(null);
    setObserver({
      lat: preset.lat,
      lon: preset.lon,
      altMeters: 20,
      label: preset.label,
      source: 'preset',
    });
    setCameraPreset('mysky');
    setCameraRequestNonce((n) => n + 1);
  }, []);

  const handleSetManualCoords = useCallback((lat: number, lon: number) => {
    if (watchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setGpsError(null);
    setObserver({
      lat,
      lon,
      altMeters: 20,
      label: 'Custom Coordinates',
      source: 'manual',
    });
    setCameraPreset('mysky');
    setCameraRequestNonce((n) => n + 1);
  }, []);

  // Compute live 1Hz satellite & ADS-B telemetry relative to observer
  const { allSatellites, allAircraft, overheadSatCount, overheadAcCount } = useMemo(() => {
    const now = new Date(nowMs);
    const sats: SatelliteState[] = [];
    let satOver = 0;

    for (const bundle of satBundles) {
      const state = propagateSatelliteState(bundle.omm, bundle.satrec, observer, now);
      if (state) {
        sats.push(state);
        if (state.isOverhead) satOver++;
      }
    }

    const elapsedSec = Math.max(0, (nowMs - adsbSnapshotMs) / 1000);
    const acs: AircraftState[] = [];
    let acOver = 0;
    for (const raw of rawAircraft) {
      const moved = deadReckonAircraft(raw, elapsedSec);
      const state = enrichAircraftState(moved, observer);
      acs.push(state);
      if (state.isOverhead) acOver++;
    }

    return {
      allSatellites: sats,
      allAircraft: acs,
      overheadSatCount: satOver,
      overheadAcCount: acOver,
    };
  }, [satBundles, rawAircraft, adsbSnapshotMs, observer, nowMs]);

  // Filtered objects for 3D Globe
  const globeSatellites = useMemo(() => {
    if (filterMode === 'aircraft') return [];
    if (filterMode === 'overhead') return allSatellites.filter((s) => s.isOverhead || s.id === selectedId);
    return allSatellites;
  }, [allSatellites, filterMode, selectedId]);

  const globeAircraft = useMemo(() => {
    if (filterMode === 'satellite') return [];
    if (filterMode === 'overhead') return allAircraft.filter((a) => a.isOverhead || a.id === selectedId);
    return allAircraft;
  }, [allAircraft, filterMode, selectedId]);

  // Filtered & sorted targets for Inspector List
  const filteredTargets: SkyTarget[] = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const combined: SkyTarget[] = [...globeSatellites, ...globeAircraft];

    const matched = q
      ? combined.filter((item) => {
          if (item.kind === 'satellite') {
            return (
              item.name.toLowerCase().includes(q) ||
              item.category.toLowerCase().includes(q) ||
              String(item.noradId).includes(q)
            );
          }
          return (
            item.callsign.toLowerCase().includes(q) ||
            item.hex.toLowerCase().includes(q) ||
            (item.aircraftType?.toLowerCase().includes(q) ?? false) ||
            (item.registration?.toLowerCase().includes(q) ?? false)
          );
        })
      : combined;

    matched.sort((a, b) => {
      if (sortMode === 'distance') return a.slantRangeKm - b.slantRangeKm;
      if (sortMode === 'altitude') return b.altKm - a.altKm;
      return b.elevationDeg - a.elevationDeg;
    });

    return matched;
  }, [globeSatellites, globeAircraft, searchQuery, sortMode]);

  const selectedTarget: SkyTarget | null = useMemo(() => {
    if (!selectedId) return null;
    return (
      allSatellites.find((s) => s.id === selectedId) ??
      allAircraft.find((a) => a.id === selectedId) ??
      null
    );
  }, [selectedId, allSatellites, allAircraft]);

  // Fetch available photo + route/summary when target selection changes
  useEffect(() => {
    if (!selectedTarget) {
      setSelectedMedia(null);
      setSelectedMediaLoading(false);
      return;
    }

    let active = true;
    setSelectedMedia(null);
    setSelectedMediaLoading(true);

    const req =
      selectedTarget.kind === 'aircraft'
        ? fetchAircraftMediaAndRoute(
            selectedTarget.hex,
            selectedTarget.callsign,
            selectedTarget.aircraftType,
          )
        : fetchSatelliteMedia(selectedTarget.noradId, selectedTarget.name, selectedTarget.category);

    req
      .then((info) => {
        if (!active) return;
        setSelectedMedia(info);
        setSelectedMediaLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setSelectedMedia(null);
        setSelectedMediaLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedTarget?.id]);

  // Recompute orbital track and next pass only when selected satellite or observer changes (or every 30s)
  const trackEpochBucket = Math.floor(nowMs / 30000);
  const { selectedTrack, selectedPass } = useMemo<{
    selectedTrack: OrbitPoint[];
    selectedPass: PassPrediction | null;
  }>(() => {
    if (!selectedTarget || selectedTarget.kind !== 'satellite') {
      return { selectedTrack: [], selectedPass: null };
    }
    const bundle = satBundles.find((b) => `sat-${b.omm.NORAD_CAT_ID}` === selectedTarget.id);
    if (!bundle) {
      return { selectedTrack: [], selectedPass: null };
    }
    const refDate = new Date(trackEpochBucket * 30000);
    return {
      selectedTrack: computeSatelliteTrack(bundle.satrec, bundle.omm, refDate, 72),
      selectedPass: predictNextPass(bundle.satrec, observer, refDate, 5, 18),
    };
  }, [selectedTarget?.id, satBundles, observer, trackEpochBucket]);

  // Recompute Flight Travels So Far arc for selected aircraft
  const flightBucket = Math.floor(nowMs / 5000);
  const selectedFlightViz: FlightVisualizationData | null = useMemo(() => {
    if (!selectedTarget || selectedTarget.kind !== 'aircraft') {
      return null;
    }
    const recorded = flightTrailsRef.current.get(selectedTarget.id) ?? [];
    const currentPoint: OrbitPoint = {
      lat: selectedTarget.lat,
      lon: selectedTarget.lon,
      altKm: selectedTarget.altKm,
      timestampMs: nowMs,
    };
    const observedTrail = [...recorded, currentPoint];
    const observedDistanceKm = computePathDistanceKm(observedTrail);

    const route = selectedMedia?.route ?? null;
    const validRoute =
      route !== null &&
      Number.isFinite(route.origin.lat) &&
      Number.isFinite(route.origin.lon) &&
      Number.isFinite(route.destination.lat) &&
      Number.isFinite(route.destination.lon);

    if (route && validRoute) {
      const startPt = recorded[0] ?? currentPoint;
      const originToStart = interpolateGreatCircle(
        route.origin.lat,
        route.origin.lon,
        startPt.lat,
        startPt.lon,
        0.4,
        startPt.altKm,
        36,
      );
      const traveledArc = [...originToStart, ...observedTrail];
      const remainingArc = interpolateGreatCircle(
        currentPoint.lat,
        currentPoint.lon,
        route.destination.lat,
        route.destination.lon,
        currentPoint.altKm,
        0.4,
        36,
      );
      const routeTraveledKm = haversineDistanceKm(
        route.origin.lat,
        route.origin.lon,
        currentPoint.lat,
        currentPoint.lon,
      );
      const routeRemKm = haversineDistanceKm(
        currentPoint.lat,
        currentPoint.lon,
        route.destination.lat,
        route.destination.lon,
      );

      return {
        traveledArc,
        remainingArc,
        observedTrail,
        observedDistanceKm,
        routeTraveledKm,
        routeTotalKm: routeTraveledKm + routeRemKm,
        origin: route.origin,
        destination: route.destination,
        isEstimatedBacktrack: false,
      };
    }

    if (observedTrail.length >= 2 && observedDistanceKm >= 0.3) {
      return {
        traveledArc: observedTrail,
        remainingArc: [],
        observedTrail,
        observedDistanceKm,
        routeTraveledKm: null,
        routeTotalKm: null,
        isEstimatedBacktrack: false,
      };
    }

    // Immediate heading backtrack vector (~140 km) before multi-poll breadcrumbs accumulate
    const back = projectBacktrackPoint(
      selectedTarget.lat,
      selectedTarget.lon,
      selectedTarget.trackDeg,
      140,
    );
    const backtrackArc = interpolateGreatCircle(
      back.lat,
      back.lon,
      currentPoint.lat,
      currentPoint.lon,
      currentPoint.altKm,
      currentPoint.altKm,
      20,
    );
    return {
      traveledArc: backtrackArc,
      remainingArc: [],
      observedTrail,
      observedDistanceKm,
      routeTraveledKm: null,
      routeTotalKm: null,
      isEstimatedBacktrack: true,
    };
  }, [selectedTarget?.id, selectedMedia, trailsVersion, flightBucket]);

  // Build visible ambient trails for airborne aircraft on the globe
  const aircraftTrails: AircraftTrailSegment[] = useMemo(() => {
    const list: AircraftTrailSegment[] = [];
    for (const ac of globeAircraft) {
      if (ac.id === selectedId || ac.altFt < 300) continue;
      const recorded = flightTrailsRef.current.get(ac.id) ?? [];
      const currentPt: OrbitPoint = {
        lat: ac.lat,
        lon: ac.lon,
        altKm: ac.altKm,
        timestampMs: nowMs,
      };
      if (recorded.length >= 2) {
        list.push({
          id: ac.id,
          points: [...recorded.slice(-24), currentPt],
          altFt: ac.altFt,
          isOverhead: ac.isOverhead,
        });
      } else if (ac.groundSpeedKts > 40) {
        const back = projectBacktrackPoint(ac.lat, ac.lon, ac.trackDeg, 75);
        list.push({
          id: ac.id,
          points: [
            { lat: back.lat, lon: back.lon, altKm: ac.altKm, timestampMs: nowMs - 180000 },
            currentPt,
          ],
          altFt: ac.altFt,
          isOverhead: ac.isOverhead,
        });
      }
    }
    return list;
  }, [globeAircraft, selectedId, trailsVersion, flightBucket]);

  const handleCameraPresetChange = useCallback((preset: CameraPreset) => {
    setCameraPreset(preset);
    setCameraRequestNonce((n) => n + 1);
  }, []);

  const handleSelectTarget = useCallback((id: string | null) => {
    setSelectedId(id);
    setDetailsExpanded(Boolean(id));
  }, []);

  return (
    <div
      className="h-dvh w-screen flex flex-col bg-[#07090E] text-slate-100 overflow-hidden"
      data-sat-count={allSatellites.length}
      data-adsb-count={allAircraft.length}
      data-overhead-count={overheadSatCount + overheadAcCount}
      data-selected-id={selectedId ?? ''}
      data-details-expanded={String(detailsExpanded)}
    >
      <HeaderBar
        filterMode={filterMode}
        onFilterModeChange={setFilterMode}
        onRequestGps={() => requestGps(false)}
        gpsLoading={gpsLoading}
        gpsActive={observer.source === 'gps'}
      />

      <main className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Primary 3D Globe Viewport */}
        <section
          aria-label="3D Earth and overhead sky globe"
          className="relative flex-1 min-h-0 lg:h-full overflow-hidden"
        >
          <GlobeViewport
            observer={observer}
            satellites={globeSatellites}
            aircraft={globeAircraft}
            aircraftTrails={aircraftTrails}
            selectedId={selectedId}
            selectedTrack={selectedTrack}
            selectedFlightViz={selectedFlightViz}
            cameraPreset={cameraPreset}
            cameraRequestNonce={cameraRequestNonce}
            onSelectTarget={handleSelectTarget}
            onCameraPresetChange={handleCameraPresetChange}
          />
        </section>

        {/* Docked Overhead Sky List & Detail Panel */}
        <SkyInspector
          observer={observer}
          gpsError={gpsError}
          onSelectPreset={handleSelectPreset}
          onSetManualCoords={handleSetManualCoords}
          feedStatus={feedStatus}
          onRefreshAdsb={() => fetchAdsb(observer.lat, observer.lon)}
          filterMode={filterMode}
          sortMode={sortMode}
          onSortModeChange={setSortMode}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          targets={filteredTargets}
          overheadSatCount={overheadSatCount}
          overheadAcCount={overheadAcCount}
          selectedTarget={selectedTarget}
          selectedPass={selectedPass}
          selectedMedia={selectedMedia}
          selectedMediaLoading={selectedMediaLoading}
          selectedFlightViz={selectedFlightViz}
          detailsExpanded={detailsExpanded}
          onToggleDetailsExpanded={() => setDetailsExpanded((v) => !v)}
          onSelectTarget={handleSelectTarget}
          onTrackSelectedOnGlobe={() => handleCameraPresetChange('target')}
          nowMs={nowMs}
        />
      </main>
    </div>
  );
}
