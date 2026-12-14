import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Crosshair,
  ExternalLink,
  MapPin,
  Maximize2,
  Minimize2,
  Plane,
  RefreshCw,
  Route,
  Satellite,
  Search,
} from 'lucide-react';
import type {
  FeedStatus,
  FilterMode,
  FlightVisualizationData,
  ObserverLocation,
  PassPrediction,
  SkyTarget,
  SortMode,
  TargetMediaInfo,
} from '../types/sky';
import {
  formatCompassBearing,
  formatCoord,
  formatRelativeTime,
  getAircraftAltitudeBand,
} from '../utils/skyMath';

export interface CityPreset {
  label: string;
  lat: number;
  lon: number;
}

export const CITY_PRESETS: CityPreset[] = [
  { label: 'San Francisco, US', lat: 37.7749, lon: -122.4194 },
  { label: 'New York, US', lat: 40.7128, lon: -74.006 },
  { label: 'London, UK', lat: 51.5072, lon: -0.1276 },
  { label: 'Tokyo, JP', lat: 35.6762, lon: 139.6503 },
  { label: 'Frankfurt, DE', lat: 50.1109, lon: 8.6821 },
  { label: 'Sydney, AU', lat: -33.8688, lon: 151.2093 },
];

interface SkyInspectorProps {
  observer: ObserverLocation;
  gpsError: string | null;
  onSelectPreset: (preset: CityPreset) => void;
  onSetManualCoords: (lat: number, lon: number) => void;
  feedStatus: FeedStatus;
  onRefreshAdsb: () => void;
  filterMode: FilterMode;
  sortMode: SortMode;
  onSortModeChange: (mode: SortMode) => void;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  targets: SkyTarget[];
  overheadSatCount: number;
  overheadAcCount: number;
  selectedTarget: SkyTarget | null;
  selectedPass: PassPrediction | null;
  selectedMedia: TargetMediaInfo | null;
  selectedMediaLoading: boolean;
  selectedFlightViz: FlightVisualizationData | null;
  detailsExpanded: boolean;
  onToggleDetailsExpanded: () => void;
  onSelectTarget: (id: string | null) => void;
  onTrackSelectedOnGlobe: () => void;
  nowMs: number;
}

function SkyRadarReticle({
  azimuthDeg,
  elevationDeg,
  kind,
  accentColor,
}: {
  azimuthDeg: number;
  elevationDeg: number;
  kind: 'satellite' | 'aircraft';
  accentColor?: string;
}) {
  const clampedEl = Math.max(0, Math.min(90, elevationDeg));
  const radius = ((90 - clampedEl) / 90) * 34;
  const rad = ((azimuthDeg - 90) * Math.PI) / 180;
  const cx = 44 + radius * Math.cos(rad);
  const cy = 44 + radius * Math.sin(rad);
  const dotColor = accentColor ?? (kind === 'satellite' ? '#22d3ee' : '#f59e0b');

  return (
    <svg
      width="88"
      height="88"
      viewBox="0 0 88 88"
      aria-label={`Sky radar position: Azimuth ${Math.round(azimuthDeg)} degrees, Elevation ${Math.round(elevationDeg)} degrees`}
      className="shrink-0"
    >
      <circle cx="44" cy="44" r="34" fill="#0B1220" stroke="#1E293B" strokeWidth="1" />
      <circle cx="44" cy="44" r="22.6" fill="none" stroke="#1E293B" strokeDasharray="2 2" strokeWidth="1" />
      <circle cx="44" cy="44" r="11.3" fill="none" stroke="#1E293B" strokeDasharray="2 2" strokeWidth="1" />
      <line x1="44" y1="10" x2="44" y2="78" stroke="#1E293B" strokeWidth="1" />
      <line x1="10" y1="44" x2="78" y2="44" stroke="#1E293B" strokeWidth="1" />
      <text x="44" y="8" textAnchor="middle" fill="#64748B" fontSize="7" fontFamily="monospace">
        N
      </text>
      <text x="82" y="46.5" textAnchor="middle" fill="#64748B" fontSize="7" fontFamily="monospace">
        E
      </text>
      <text x="44" y="85" textAnchor="middle" fill="#64748B" fontSize="7" fontFamily="monospace">
        S
      </text>
      <text x="6" y="46.5" textAnchor="middle" fill="#64748B" fontSize="7" fontFamily="monospace">
        W
      </text>
      <line x1="44" y1="44" x2={cx} y2={cy} stroke={dotColor} strokeOpacity="0.45" strokeWidth="1.2" />
      <circle cx={cx} cy={cy} r="3.6" fill={dotColor} />
    </svg>
  );
}

export function SkyInspector({
  observer,
  gpsError,
  onSelectPreset,
  onSetManualCoords,
  feedStatus,
  onRefreshAdsb,
  filterMode,
  sortMode,
  onSortModeChange,
  searchQuery,
  onSearchQueryChange,
  targets,
  overheadSatCount,
  overheadAcCount,
  selectedTarget,
  selectedPass,
  selectedMedia,
  selectedMediaLoading,
  selectedFlightViz,
  detailsExpanded,
  onToggleDetailsExpanded,
  onSelectTarget,
  onTrackSelectedOnGlobe,
  nowMs,
}: SkyInspectorProps) {
  const [locationOpen, setLocationOpen] = useState(false);
  const [latInput, setLatInput] = useState(observer.lat.toFixed(4));
  const [lonInput, setLonInput] = useState(observer.lon.toFixed(4));
  const [coordError, setCoordError] = useState<string | null>(null);
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const detailScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (selectedTarget && detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
    setFailedImageUrl(null);
  }, [selectedTarget?.id]);

  useEffect(() => {
    setFailedImageUrl(null);
  }, [selectedMedia?.imageUrl]);

  useEffect(() => {
    setLatInput(observer.lat.toFixed(4));
    setLonInput(observer.lon.toFixed(4));
  }, [observer.lat, observer.lon]);

  const handleApplyManual = (e: React.FormEvent) => {
    e.preventDefault();
    const lat = Number(latInput);
    const lon = Number(lonInput);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      setCoordError('Latitude must be between -90 and 90.');
      return;
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      setCoordError('Longitude must be between -180 and 180.');
      return;
    }
    setCoordError(null);
    onSetManualCoords(lat, lon);
    setLocationOpen(false);
  };

  const satLabel =
    feedStatus.satSource === 'celestrak'
      ? `CelesTrak SGP4 (${feedStatus.satCount})`
      : feedStatus.satSource === 'tle-api'
        ? `NORAD TLE Live (${feedStatus.satCount})`
        : feedStatus.satSource === 'catalog'
          ? `NORAD Catalog SGP4 (${feedStatus.satCount})`
          : 'Loading orbits...';

  const adsbLabel =
    feedStatus.adsbSource === 'adsb.lol'
      ? `adsb.lol (${feedStatus.adsbCount})`
      : feedStatus.adsbSource === 'adsb.fi'
        ? `adsb.fi (${feedStatus.adsbCount})`
        : feedStatus.adsbSource === 'airplanes.live'
          ? `airplanes.live (${feedStatus.adsbCount})`
          : feedStatus.adsbSource === 'opensky'
            ? `OpenSky (${feedStatus.adsbCount})`
            : feedStatus.adsbSource === 'loading'
              ? 'Scanning airspace...'
              : 'ADS-B offline';

  const isExpandedDetail = Boolean(selectedTarget && detailsExpanded);

  return (
    <aside
      aria-label="Overhead sky telemetry and details"
      className={`w-full shrink-0 flex flex-col bg-[#0B0F19] border-t lg:border-t-0 lg:border-l border-slate-800/90 overflow-hidden transition-[height,width] duration-200 ${
        isExpandedDetail
          ? 'h-[62dvh] lg:h-full lg:w-[450px] xl:w-[490px]'
          : 'h-[55dvh] lg:h-full lg:w-[400px] xl:w-[420px]'
      }`}
    >
      <div className="px-4 py-3 border-b border-slate-800/90 bg-[#0E1422]">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-emerald-400 font-medium">
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{observer.label}</span>
            </div>
            <div className="mt-0.5 text-xs font-mono-tabular text-slate-400">
              {formatCoord(observer.lat, 'N', 'S')} · {formatCoord(observer.lon, 'E', 'W')}
              {observer.accuracyMeters ? ` · ±${Math.round(observer.accuracyMeters)}m` : ''}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setLatInput(observer.lat.toFixed(4));
              setLonInput(observer.lon.toFixed(4));
              setCoordError(null);
              setLocationOpen((o) => !o);
            }}
            aria-expanded={locationOpen}
            className="min-h-[36px] px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 hover:bg-slate-800 border border-slate-700/80 rounded-md flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Location</span>
            {locationOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {gpsError && (
          <p className="mt-1.5 text-[11px] text-amber-400" role="status">
            {gpsError}
          </p>
        )}

        {locationOpen && (
          <div className="mt-3 pt-3 border-t border-slate-800 space-y-3">
            <div className="grid grid-cols-2 gap-1.5">
              {CITY_PRESETS.map((city) => (
                <button
                  key={city.label}
                  type="button"
                  onClick={() => {
                    onSelectPreset(city);
                    setLocationOpen(false);
                  }}
                  className="min-h-[34px] px-2.5 py-1 text-left text-xs text-slate-300 hover:text-white bg-[#131B2E] hover:bg-slate-800 border border-slate-800 rounded transition-colors truncate cursor-pointer"
                >
                  {city.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleApplyManual} className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="obs-lat-input" className="block text-[11px] text-slate-400 mb-1">
                  Latitude
                </label>
                <input
                  id="obs-lat-input"
                  type="text"
                  inputMode="decimal"
                  value={latInput}
                  onChange={(e) => setLatInput(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs font-mono-tabular bg-[#07090E] text-slate-100 border border-slate-700 rounded focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label htmlFor="obs-lon-input" className="block text-[11px] text-slate-400 mb-1">
                  Longitude
                </label>
                <input
                  id="obs-lon-input"
                  type="text"
                  inputMode="decimal"
                  value={lonInput}
                  onChange={(e) => setLonInput(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs font-mono-tabular bg-[#07090E] text-slate-100 border border-slate-700 rounded focus:outline-none focus:border-cyan-500"
                />
              </div>
              {coordError && (
                <p className="col-span-2 text-xs text-rose-400" role="alert">
                  {coordError}
                </p>
              )}
              <button
                type="submit"
                className="col-span-2 min-h-[36px] px-3 py-1.5 text-xs font-medium bg-cyan-500 text-slate-950 hover:bg-cyan-400 rounded transition-colors cursor-pointer"
              >
                Apply Coordinates
              </button>
            </form>
          </div>
        )}

        <div className="mt-2 pt-2 border-t border-slate-800/70 flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="truncate font-mono-tabular">
            <span>{satLabel}</span>
            <span aria-hidden="true" className="mx-1.5">
              ·
            </span>
            <span
              className={feedStatus.adsbSource === 'unavailable' ? 'text-amber-400' : ''}
              title={feedStatus.adsbSource === 'unavailable' ? feedStatus.adsbError : undefined}
            >
              {adsbLabel}
            </span>
          </div>
          <button
            type="button"
            onClick={onRefreshAdsb}
            aria-label="Refresh live ADS-B traffic"
            className="p-1.5 text-slate-400 hover:text-cyan-300 transition-colors shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${feedStatus.adsbSource === 'loading' ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {selectedTarget ? (
        <div ref={detailScrollRef} className="flex-1 overflow-y-auto sky-scroll p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onSelectTarget(null)}
              className="min-h-[36px] px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 border border-slate-700/80 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Targets</span>
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleDetailsExpanded}
                aria-expanded={detailsExpanded}
                aria-label={detailsExpanded ? 'Compact details' : 'Expand details'}
                title={detailsExpanded ? 'Compact details panel' : 'Expand details panel'}
                className="min-h-[36px] px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 border border-slate-700/80 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {detailsExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                <span>{detailsExpanded ? 'Compact' : 'Expand'}</span>
              </button>

              <button
                type="button"
                onClick={onTrackSelectedOnGlobe}
                className="min-h-[36px] px-3 py-1 text-xs font-medium bg-cyan-500 text-slate-950 hover:bg-cyan-400 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>Track on Globe</span>
              </button>
            </div>
          </div>

          {selectedMedia?.imageUrl && selectedMedia.imageUrl !== failedImageUrl ? (
            <div className="relative rounded-lg overflow-hidden border border-slate-800 bg-[#07090E]">
              <img
                src={selectedMedia.imageUrl}
                alt={selectedMedia.imageAlt}
                loading="lazy"
                onError={() => setFailedImageUrl(selectedMedia.imageUrl ?? null)}
                className="w-full h-32 sm:h-36 object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-[#07090E]/95 via-[#07090E]/70 to-transparent flex items-center justify-between gap-2 text-[10px] text-slate-300">
                <span className="truncate">{selectedMedia.attribution || selectedMedia.imageAlt}</span>
                {selectedMedia.sourceUrl && (
                  <a
                    href={selectedMedia.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open photo source"
                    className="text-cyan-300 hover:text-cyan-200 shrink-0"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          ) : selectedMediaLoading ? (
            <div className="h-24 rounded-lg border border-slate-800/80 bg-[#0E1422] animate-pulse flex items-center justify-center text-xs text-slate-500">
              Checking available photo &amp; route...
            </div>
          ) : null}

          <div className="pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2 text-xs font-medium">
              {selectedTarget.kind === 'satellite' ? (
                <span className="text-cyan-400 flex items-center gap-1">
                  <Satellite className="w-3.5 h-3.5" />
                  Satellite
                </span>
              ) : (
                (() => {
                  const acBand = getAircraftAltitudeBand(selectedTarget.altFt);
                  return (
                    <span className="flex items-center gap-1" style={{ color: acBand.cssHex }}>
                      <Plane className="w-3.5 h-3.5" />
                      ADS-B Aircraft · {acBand.label} ({acBand.rangeLabel})
                    </span>
                  );
                })()
              )}
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className={selectedTarget.isOverhead ? 'text-emerald-400' : 'text-slate-400'}>
                {selectedTarget.isOverhead ? 'Above Horizon' : 'Below Horizon'}
              </span>
            </div>

            <h2 className="mt-1 text-lg font-semibold text-slate-100 tracking-tight">
              {selectedTarget.kind === 'satellite' ? selectedTarget.name : selectedTarget.callsign}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400 font-mono-tabular">
              {selectedTarget.kind === 'satellite'
                ? `NORAD ${selectedTarget.noradId} · ${selectedTarget.category} · ${selectedTarget.orbitRegime}`
                : `ICAO ${selectedTarget.hex}${
                    selectedMedia?.aircraftDetails?.manufacturer || selectedMedia?.aircraftDetails?.model
                      ? ` · ${[selectedMedia.aircraftDetails.manufacturer, selectedMedia.aircraftDetails.model].filter(Boolean).join(' ')}`
                      : selectedTarget.aircraftType
                        ? ` · ${selectedTarget.aircraftType}`
                        : ''
                  }${
                    selectedMedia?.aircraftDetails?.registration || selectedTarget.registration
                      ? ` · ${selectedMedia?.aircraftDetails?.registration || selectedTarget.registration}`
                      : ''
                  }`}
            </p>
            {selectedTarget.kind === 'aircraft' && selectedMedia?.aircraftDetails?.owner && (
              <p className="mt-1 text-xs text-slate-300">{selectedMedia.aircraftDetails.owner}</p>
            )}
            {selectedTarget.kind === 'satellite' && selectedMedia?.summary && (
              <p className="mt-1.5 text-xs text-slate-400 leading-relaxed line-clamp-3">
                {selectedMedia.summary}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 p-3 bg-[#101726] border border-slate-800 rounded-lg">
            <div className="grid grid-cols-2 gap-x-5 gap-y-2.5 flex-1">
              <div>
                <div className="text-[11px] text-slate-400">Elevation</div>
                <div className="text-base font-semibold font-mono-tabular text-slate-100">
                  {selectedTarget.elevationDeg.toFixed(1)}°
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Azimuth</div>
                <div className="text-base font-semibold font-mono-tabular text-slate-100">
                  {formatCompassBearing(selectedTarget.azimuthDeg)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Slant Range</div>
                <div className="text-sm font-medium font-mono-tabular text-slate-200">
                  {Math.round(selectedTarget.slantRangeKm).toLocaleString()} km
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Altitude</div>
                <div className="text-sm font-medium font-mono-tabular text-slate-200">
                  {selectedTarget.kind === 'satellite'
                    ? `${Math.round(selectedTarget.altKm).toLocaleString()} km`
                    : `${Math.round(selectedTarget.altFt).toLocaleString()} ft`}
                </div>
                {selectedTarget.kind === 'aircraft' && (
                  <div
                    className="text-[10px] font-mono-tabular mt-0.5"
                    style={{ color: getAircraftAltitudeBand(selectedTarget.altFt).cssHex }}
                  >
                    {getAircraftAltitudeBand(selectedTarget.altFt).label} ·{' '}
                    {getAircraftAltitudeBand(selectedTarget.altFt).rangeLabel}
                  </div>
                )}
              </div>
            </div>

            <SkyRadarReticle
              azimuthDeg={selectedTarget.azimuthDeg}
              elevationDeg={selectedTarget.elevationDeg}
              kind={selectedTarget.kind}
              accentColor={
                selectedTarget.kind === 'aircraft'
                  ? getAircraftAltitudeBand(selectedTarget.altFt).cssHex
                  : undefined
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
              <div className="text-slate-400">Velocity</div>
              <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                {selectedTarget.kind === 'satellite'
                  ? `${selectedTarget.speedKmS.toFixed(2)} km/s`
                  : `${Math.round(selectedTarget.groundSpeedKts)} kts`}
              </div>
            </div>

            <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
              <div className="text-slate-400">
                {selectedTarget.kind === 'satellite' ? 'Orbit Period' : 'Heading Track'}
              </div>
              <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                {selectedTarget.kind === 'satellite'
                  ? `${selectedTarget.periodMin.toFixed(1)} min`
                  : formatCompassBearing(selectedTarget.trackDeg)}
              </div>
            </div>

            <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
              <div className="text-slate-400">Sub-Point Lat</div>
              <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                {formatCoord(selectedTarget.lat, 'N', 'S')}
              </div>
            </div>

            <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
              <div className="text-slate-400">Sub-Point Lon</div>
              <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                {formatCoord(selectedTarget.lon, 'E', 'W')}
              </div>
            </div>

            {selectedTarget.kind === 'satellite' ? (
              <>
                <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
                  <div className="text-slate-400">Inclination</div>
                  <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                    {selectedTarget.inclinationDeg.toFixed(2)}°
                  </div>
                </div>
                <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
                  <div className="text-slate-400">COSPAR ID</div>
                  <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                    {selectedTarget.cosparId}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
                  <div className="text-slate-400">Vertical Rate</div>
                  <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                    {selectedTarget.vertRateFpm > 60
                      ? `+${selectedTarget.vertRateFpm} fpm`
                      : selectedTarget.vertRateFpm < -60
                        ? `${selectedTarget.vertRateFpm} fpm`
                        : 'Level'}
                  </div>
                </div>
                <div className="p-2.5 bg-[#0E1422] border border-slate-800/80 rounded-md">
                  <div className="text-slate-400">Squawk / Ground</div>
                  <div className="mt-1 text-sm font-medium font-mono-tabular text-slate-100">
                    {selectedTarget.squawk || '—'} · {Math.round(selectedTarget.groundRangeKm)} km
                  </div>
                </div>
              </>
            )}
          </div>

          {selectedTarget.kind === 'aircraft' && selectedFlightViz && (
            <div className="p-3 bg-[#0E1422] border border-slate-800/80 rounded-md space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-200">
                <span className="flex items-center gap-1.5">
                  <Route className="w-3.5 h-3.5 text-amber-400" />
                  <span>Flight Travels So Far</span>
                </span>
                {selectedFlightViz.routeTraveledKm !== null && selectedFlightViz.routeTotalKm ? (
                  <span className="font-mono-tabular text-amber-300">
                    {Math.min(
                      100,
                      Math.round((selectedFlightViz.routeTraveledKm / selectedFlightViz.routeTotalKm) * 100),
                    )}
                    % complete
                  </span>
                ) : (
                  <span className="font-mono-tabular text-slate-400">
                    {selectedFlightViz.observedTrail.length} pts tracked
                  </span>
                )}
              </div>

              {selectedFlightViz.origin && selectedFlightViz.destination ? (
                <>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono-tabular font-semibold text-amber-300">
                        {selectedFlightViz.origin.code}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {selectedFlightViz.origin.municipality || selectedFlightViz.origin.name}
                      </div>
                    </div>
                    <div className="flex-1 px-2 flex items-center gap-1">
                      <div className="h-1.5 flex-1 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-amber-400 rounded-full"
                          style={{
                            width: `${
                              selectedFlightViz.routeTraveledKm && selectedFlightViz.routeTotalKm
                                ? Math.max(
                                    4,
                                    Math.min(
                                      100,
                                      Math.round(
                                        (selectedFlightViz.routeTraveledKm / selectedFlightViz.routeTotalKm) * 100,
                                      ),
                                    ),
                                  )
                                : 50
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                    <div className="min-w-0 text-right">
                      <div className="font-mono-tabular font-semibold text-cyan-300">
                        {selectedFlightViz.destination.code}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {selectedFlightViz.destination.municipality || selectedFlightViz.destination.name}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-400 pt-1 border-t border-slate-800/70">
                    <span>
                      Flown: {Math.round(selectedFlightViz.routeTraveledKm ?? 0).toLocaleString()} km
                    </span>
                    <span>
                      Remaining:{' '}
                      {Math.max(
                        0,
                        Math.round(
                          (selectedFlightViz.routeTotalKm ?? 0) - (selectedFlightViz.routeTraveledKm ?? 0),
                        ),
                      ).toLocaleString()}{' '}
                      km
                    </span>
                  </div>
                </>
              ) : (
                <div className="space-y-1 text-xs font-mono-tabular text-slate-300">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Live Observed Path</span>
                    <span className="text-amber-300">
                      {selectedFlightViz.observedDistanceKm >= 0.2
                        ? `${selectedFlightViz.observedDistanceKm.toFixed(1)} km`
                        : 'Recording track...'}
                    </span>
                  </div>
                  <p className="font-sans text-[11px] text-slate-400">
                    {selectedFlightViz.isEstimatedBacktrack
                      ? 'Showing heading backtrack vector on the globe; live ADS-B breadcrumbs extend automatically every 15s.'
                      : 'Amber line on the globe traces this aircraft’s observed ADS-B flight path so far.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {selectedTarget.kind === 'satellite' && (
            <div className="p-3 bg-[#0E1422] border border-slate-800/80 rounded-md">
              <div className="text-xs font-medium text-slate-300">Next Overhead Pass (≥ 5° El)</div>
              {selectedPass ? (
                <div className="mt-1.5 space-y-1 text-xs font-mono-tabular text-slate-300">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">
                      {selectedPass.currentlyOverhead ? 'Active Pass Ends' : 'Rise (AOS)'}
                    </span>
                    <span className="text-cyan-300">
                      {selectedPass.currentlyOverhead
                        ? formatRelativeTime(selectedPass.losTimeMs, nowMs)
                        : `${formatRelativeTime(selectedPass.aosTimeMs, nowMs)} · ${formatCompassBearing(selectedPass.aosAzimuthDeg)}`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Peak Elevation</span>
                    <span>
                      {selectedPass.maxElevationDeg.toFixed(1)}° ({formatRelativeTime(selectedPass.maxTimeMs, nowMs)})
                    </span>
                  </div>
                </div>
              ) : (
                <p className="mt-1 text-xs text-slate-400">
                  No pass above 5° predicted within the next 18 hours from this location.
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="px-4 py-2.5 border-b border-slate-800/80 space-y-2.5 bg-[#0B0F19]">
            <div className="flex items-center justify-between text-xs">
              <div className="font-medium text-slate-200">
                <span className="font-mono-tabular text-emerald-400">{overheadSatCount + overheadAcCount}</span>{' '}
                above horizon
              </div>
              <div className="font-mono-tabular text-slate-400">
                <span className="text-cyan-400">{overheadSatCount}</span> sat ·{' '}
                <span className="text-amber-400">{overheadAcCount}</span> ac
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => onSearchQueryChange(e.target.value)}
                  placeholder="Search ISS, callsign, NORAD..."
                  aria-label="Search satellites or aircraft"
                  className="w-full h-9 pl-8 pr-2.5 text-xs bg-[#07090E] text-slate-100 placeholder:text-slate-500 border border-slate-800 rounded-md focus:outline-none focus:border-cyan-500"
                />
              </div>

              <label htmlFor="sort-targets-select" className="sr-only">
                Sort targets
              </label>
              <select
                id="sort-targets-select"
                value={sortMode}
                onChange={(e) => onSortModeChange(e.target.value as SortMode)}
                className="h-9 px-2 text-xs bg-[#07090E] text-slate-200 border border-slate-800 rounded-md focus:outline-none focus:border-cyan-500"
              >
                <option value="elevation">Highest El</option>
                <option value="distance">Closest</option>
                <option value="altitude">Altitude</option>
              </select>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto sky-scroll divide-y divide-slate-800/60">
            {targets.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <p className="text-sm font-medium text-slate-300">
                  {filterMode === 'aircraft' && feedStatus.adsbSource === 'unavailable'
                    ? 'Live ADS-B feed temporarily unreachable'
                    : 'No matching targets in this view'}
                </p>
                <p className="text-xs text-slate-500">
                  {filterMode === 'aircraft' && feedStatus.adsbSource === 'unavailable' && feedStatus.adsbError
                    ? feedStatus.adsbError
                    : filterMode === 'overhead'
                      ? 'Try switching to All Sky or check back in a minute as satellites orbit overhead.'
                      : 'Adjust your search query or refresh the live feed.'}
                </p>
              </div>
            ) : (
              targets.slice(0, 80).map((t) => {
                const isSat = t.kind === 'satellite';
                const acBand = isSat ? null : getAircraftAltitudeBand(t.altFt);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTarget(t.id)}
                    className="w-full min-h-[58px] px-4 py-2.5 text-left flex items-center justify-between gap-3 hover:bg-[#121A2B] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 border ${
                          isSat ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400' : ''
                        }`}
                        style={
                          acBand
                            ? {
                                color: acBand.cssHex,
                                borderColor: `${acBand.cssHex}55`,
                                backgroundColor: `${acBand.cssHex}18`,
                              }
                            : undefined
                        }
                        aria-hidden="true"
                      >
                        {isSat ? <Satellite className="w-4 h-4" /> : <Plane className="w-4 h-4" />}
                      </span>

                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-100 truncate">
                          {isSat ? t.name : t.callsign}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate font-mono-tabular">
                          {isSat ? (
                            `${t.category} · ${Math.round(t.altKm)} km`
                          ) : (
                            <>
                              {t.aircraftType || 'Aircraft'} · {Math.round(t.altFt).toLocaleString()} ft ·{' '}
                              <span style={{ color: acBand?.cssHex }}>{acBand?.label}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono-tabular">
                      <div
                        className={`text-xs font-semibold ${
                          t.isOverhead
                            ? isSat
                              ? 'text-cyan-300'
                              : ''
                            : 'text-slate-400'
                        }`}
                        style={t.isOverhead && acBand ? { color: acBand.cssHex } : undefined}
                      >
                        {t.elevationDeg.toFixed(1)}° El
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {Math.round(t.slantRangeKm).toLocaleString()} km
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </>
      )}
    </aside>
  );
}
