import { LocateFixed, Loader2 } from 'lucide-react';
import type { FilterMode } from '../types/sky';

interface HeaderBarProps {
  filterMode: FilterMode;
  onFilterModeChange: (mode: FilterMode) => void;
  onRequestGps: () => void;
  gpsLoading: boolean;
  gpsActive: boolean;
}

const FILTER_OPTIONS: Array<{ id: FilterMode; label: string }> = [
  { id: 'overhead', label: 'Overhead' },
  { id: 'all', label: 'All Sky' },
  { id: 'satellite', label: 'Satellites' },
  { id: 'aircraft', label: 'Aircraft' },
];

export function HeaderBar({
  filterMode,
  onFilterModeChange,
  onRequestGps,
  gpsLoading,
  gpsActive,
}: HeaderBarProps) {
  return (
    <header className="h-12 shrink-0 flex items-center justify-between gap-4 sm:gap-8 px-3 sm:px-5 bg-[#0A0E17] border-b border-slate-800/90 z-20">
      {/* Zone 1: Single-line Brand Wordmark */}
      <div className="text-base sm:text-lg font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
        OverHead
      </div>

      {/* Zone 2: Clean single-line filter links/tabs */}
      <nav aria-label="Sky layer filters" className="hidden md:flex items-center gap-6">
        {FILTER_OPTIONS.map((opt) => {
          const active = filterMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onFilterModeChange(opt.id)}
              aria-pressed={active}
              className={`py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer ${
                active
                  ? 'text-cyan-300 border-cyan-400'
                  : 'text-slate-400 border-transparent hover:text-slate-100 hover:border-slate-700'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </nav>

      {/* Mobile compact filter select */}
      <div className="flex md:hidden items-center min-w-0">
        <label htmlFor="mobile-sky-filter" className="sr-only">
          Filter sky layer
        </label>
        <select
          id="mobile-sky-filter"
          value={filterMode}
          onChange={(e) => onFilterModeChange(e.target.value as FilterMode)}
          className="h-9 px-2.5 text-xs font-medium bg-[#111827] text-slate-100 border border-slate-700 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
        >
          {FILTER_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Zone 3: Single Primary Action */}
      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onRequestGps}
          disabled={gpsLoading}
          className={`min-h-[38px] px-3 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded-md flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            gpsActive
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/25'
              : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
          } disabled:opacity-60`}
        >
          {gpsLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <LocateFixed className="w-4 h-4" />
          )}
          <span>{gpsLoading ? 'Locating...' : gpsActive ? 'GPS Locked' : 'Use My GPS'}</span>
        </button>
      </div>
    </header>
  );
}
