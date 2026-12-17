import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CUSTOM_UNICODE_PRESETS,
  UNICODE_CATEGORIES,
  formatCodePoint,
  formatCodepoints,
  getUnicodePresetsForCategory,
  type UnicodeCategoryId,
  type UnicodePresetEntry,
} from '../data/unicode-presets';
import { flattenGlyphContours, getGlyphStatus, type GlyphStatus } from '../core/diacritic-composer';
import type { UfoGlyph } from '../core/types';
import { contourBounds, contoursToPathData } from './path-data';

export interface UnicodeGridProps {
  glyphs: Record<string, UfoGlyph>;
  busy?: boolean;
  onAssignCell(entry: UnicodePresetEntry): void;
  onBatchAssign(sequence: string): void;
  onGenerateVietnamese(): void;
  onSendToAI(glyphName: string): void;
  onDecompose?(glyphName: string): void;
  onSelectGlyph?(glyphName: string): void;
}

interface PreviewData {
  d: string;
  viewBox: string;
}

const ROW_HEIGHT = 106;
const CELL_GAP = 6;
const MIN_CELL_WIDTH = 76;
const STATUS_DOT: Record<GlyphStatus, string> = {
  empty: 'bg-neutral-600',
  direct: 'bg-emerald-400',
  component: 'bg-sky-400',
  overridden: 'bg-amber-400',
};
const STATUS_TEXT: Record<GlyphStatus, string> = {
  empty: 'text-neutral-500',
  direct: 'text-emerald-300',
  component: 'text-sky-300',
  overridden: 'text-amber-300',
};

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function buildPreview(glyph: UfoGlyph, glyphs: Record<string, UfoGlyph>): PreviewData | null {
  try {
    const contours = flattenGlyphContours(glyph, glyphs);
    if (contours.length === 0) return null;
    const bounds = contourBounds(contours);
    if (!bounds) return null;
    const d = contoursToPathData(contours);
    if (!d) return null;
    const minX = Math.min(bounds.minX, 0);
    const maxX = Math.max(bounds.maxX, glyph.advanceWidth, 1);
    const minY = Math.min(bounds.minY, 0);
    const maxY = Math.max(bounds.maxY, 1);
    const padX = Math.max((maxX - minX) * 0.08, 10);
    const padY = Math.max((maxY - minY) * 0.08, 10);
    return {
      d,
      viewBox: `${formatNumber(minX - padX)} ${formatNumber(-(maxY + padY))} ${formatNumber(maxX - minX + padX * 2)} ${formatNumber(maxY - minY + padY * 2)}`,
    };
  } catch {
    return null;
  }
}

function parseSearchCodepoint(query: string): number | null {
  const q = query.trim().toLowerCase();
  const uPlus = /^u\s*\+?\s*([0-9a-f]{1,6})$/.exec(q);
  if (uPlus) {
    const cp = parseInt(uPlus[1], 16);
    return cp <= 0x10ffff ? cp : null;
  }
  const prefix = /^0x([0-9a-f]{1,6})$/.exec(q);
  if (prefix) {
    const cp = parseInt(prefix[1], 16);
    return cp <= 0x10ffff ? cp : null;
  }
  if (/^[0-9a-f]{4,6}$/.test(q)) {
    const cp = parseInt(q, 16);
    return cp <= 0x10ffff ? cp : null;
  }
  return null;
}

function matchesEntry(entry: UnicodePresetEntry, query: string, codepointFilter: number | null): boolean {
  if (codepointFilter !== null) return entry.codepoints.includes(codepointFilter);
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (entry.glyphName.toLowerCase().includes(q)) return true;
  if (entry.char && entry.char.toLowerCase().includes(q)) return true;
  return entry.codepoints.some((cp) => formatCodePoint(cp).toLowerCase().includes(q));
}

function displayChar(entry: UnicodePresetEntry): string {
  if (entry.category === 'dau') {
    if (!entry.char) return '◌';
    return `◌${entry.char}`;
  }
  return entry.char || '◌';
}

export function UnicodeGrid({
  glyphs,
  busy = false,
  onAssignCell,
  onBatchAssign,
  onGenerateVietnamese,
  onSendToAI,
  onDecompose,
  onSelectGlyph,
}: UnicodeGridProps) {
  const [activeCategory, setActiveCategory] = useState<UnicodeCategoryId>('vietnamese');
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [batchSequence, setBatchSequence] = useState('ABCDEF');
  const [customEntries, setCustomEntries] = useState<UnicodePresetEntry[]>([]);
  const [customChar, setCustomChar] = useState('');
  const [customHex, setCustomHex] = useState('');
  const [customName, setCustomName] = useState('');
  const [customError, setCustomError] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({ width: 320, height: 360 });
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Recomputed on every glyph map change so a base/mark update refreshes all dependent thumbnails.
  const previews = useMemo(() => {
    const out: Record<string, PreviewData | null> = {};
    for (const [name, glyph] of Object.entries(glyphs)) {
      out[name] = buildPreview(glyph, glyphs);
    }
    return out;
  }, [glyphs]);

  const entries = useMemo(() => {
    if (activeCategory === 'custom') return [...CUSTOM_UNICODE_PRESETS, ...customEntries];
    return getUnicodePresetsForCategory(activeCategory);
  }, [activeCategory, customEntries]);

  const codepointFilter = useMemo(() => parseSearchCodepoint(query), [query]);
  const filtered = useMemo(
    () => entries.filter((entry) => matchesEntry(entry, query, codepointFilter)),
    [entries, query, codepointFilter],
  );

  const completedCount = useMemo(
    () => entries.reduce((sum, entry) => sum + (glyphs[entry.glyphName] !== undefined ? 1 : 0), 0),
    [entries, glyphs],
  );

  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.glyphName === selectedName) ?? null,
    [entries, selectedName],
  );
  const selectedGlyph = selectedEntry ? glyphs[selectedEntry.glyphName] ?? null : null;
  const selectedStatus = getGlyphStatus(selectedGlyph);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setViewport({ width: el.clientWidth || 320, height: el.clientHeight || 360 });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeCategory, query]);

  const columns = Math.max(1, Math.floor((viewport.width + CELL_GAP) / (MIN_CELL_WIDTH + CELL_GAP)));
  const totalRows = Math.ceil(filtered.length / columns);
  const overscan = 2;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - overscan);
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + viewport.height) / ROW_HEIGHT) + overscan);
  const slice = filtered.slice(startRow * columns, endRow * columns);

  const selectEntry = (entry: UnicodePresetEntry) => {
    setSelectedName(entry.glyphName);
    onSelectGlyph?.(entry.glyphName);
  };

  const handleAddCustom = () => {
    setCustomError('');
    let cp: number | null = null;
    const hex = customHex.trim().replace(/^u\+?/i, '').replace(/^0x/i, '');
    if (hex) {
      if (!/^[0-9a-f]{1,6}$/i.test(hex)) {
        setCustomError('Unicode hex must be 1–6 hex digits (for example 1EA5).');
        return;
      }
      cp = parseInt(hex, 16);
    } else if (customChar) {
      cp = customChar.codePointAt(0) ?? null;
    }
    if (cp === null || !Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) {
      setCustomError('Enter a character or a valid Unicode codepoint.');
      return;
    }
    if (cp >= 0xd800 && cp <= 0xdfff) {
      setCustomError('Surrogate codepoints are not valid characters.');
      return;
    }
    const hexLabel = cp.toString(16).toUpperCase().padStart(4, '0');
    const glyphName = customName.trim() || `uni${hexLabel}`;
    if (!/^[A-Za-z0-9_.-]+$/.test(glyphName)) {
      setCustomError('Glyph name may only contain letters, digits, underscore, hyphen or dot.');
      return;
    }
    if (customEntries.some((entry) => entry.glyphName === glyphName)) {
      setCustomError(`Custom glyph "${glyphName}" already exists.`);
      return;
    }
    const entry: UnicodePresetEntry = {
      glyphName,
      char: String.fromCodePoint(cp),
      codepoints: [cp],
      category: 'custom',
    };
    setCustomEntries((prev) => [...prev, entry]);
    setSelectedName(glyphName);
    onSelectGlyph?.(glyphName);
    setCustomChar('');
    setCustomHex('');
    setCustomName('');
  };

  return (
    <section className="space-y-2 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Unicode grid</h2>
        <span className="text-[11px] text-neutral-300">
          {completedCount} / {entries.length} complete
        </span>
      </div>

      <div className="flex flex-wrap gap-1">
        {UNICODE_CATEGORIES.map((category) => (
          <button
            key={category.id}
            type="button"
            onClick={() => setActiveCategory(category.id)}
            className={`rounded-md px-2 py-1 text-[10px] font-medium ${
              activeCategory === category.id
                ? 'bg-sky-700 text-white'
                : 'bg-neutral-700/70 text-neutral-300 hover:bg-neutral-600'
            }`}
          >
            {category.label}
          </button>
        ))}
      </div>

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search character, glyph name or U+1EA5"
        spellCheck={false}
        className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-100 outline-none focus:border-sky-600"
      />

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onGenerateVietnamese}
          disabled={busy}
          className="rounded-md bg-emerald-700 px-2.5 py-1.5 text-[11px] font-medium hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Generate Vietnamese (134)
        </button>
        <span className="text-[10px] text-neutral-500">
          {filtered.length} shown · {completedCount}/{entries.length} done
        </span>
      </div>

      <div className="flex gap-1.5">
        <input
          value={batchSequence}
          onChange={(e) => setBatchSequence(e.target.value)}
          placeholder="Sequence, e.g. ABCDEF or Tiếng Việt"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-[11px] text-neutral-100 outline-none focus:border-sky-600"
        />
        <button
          type="button"
          onClick={() => onBatchAssign(batchSequence)}
          disabled={busy || batchSequence.length === 0}
          className="rounded-md bg-indigo-700 px-2.5 py-1.5 text-[11px] font-medium hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Batch Assign
        </button>
      </div>

      {activeCategory === 'custom' && (
        <div className="space-y-1.5 rounded-md border border-neutral-700 bg-neutral-900/60 p-2">
          <div className="grid grid-cols-3 gap-1.5">
            <input
              value={customChar}
              onChange={(e) => setCustomChar(e.target.value)}
              placeholder="Char"
              className="min-w-0 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px]"
            />
            <input
              value={customHex}
              onChange={(e) => setCustomHex(e.target.value)}
              placeholder="U+XXXX"
              spellCheck={false}
              className="min-w-0 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px]"
            />
            <input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Glyph name"
              spellCheck={false}
              className="min-w-0 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px]"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleAddCustom}
              className="rounded bg-neutral-700 px-2 py-1 text-[10px] font-medium hover:bg-neutral-600"
            >
              Add custom cell
            </button>
            {customError && <span className="text-[10px] text-red-400">{customError}</span>}
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="max-h-[360px] min-h-[150px] overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900/50"
      >
        {filtered.length === 0 ? (
          <div className="flex h-32 items-center justify-center text-[11px] text-neutral-500">
            No characters match this filter.
          </div>
        ) : (
          <div className="relative" style={{ height: totalRows * ROW_HEIGHT + CELL_GAP }}>
            <div
              className="absolute left-0 right-0"
              style={{
                top: startRow * ROW_HEIGHT,
                display: 'grid',
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                gap: `${CELL_GAP}px`,
                padding: `${CELL_GAP}px`,
              }}
            >
              {slice.map((entry) => {
                const glyph = glyphs[entry.glyphName] ?? null;
                const status = getGlyphStatus(glyph);
                const preview = previews[entry.glyphName] ?? null;
                const isSelected = entry.glyphName === selectedName;
                return (
                  <button
                    key={entry.glyphName}
                    type="button"
                    onClick={() => selectEntry(entry)}
                    title={`${entry.glyphName} ${formatCodepoints(entry.codepoints)} (${status})`}
                    className={`flex h-[100px] flex-col items-stretch justify-between rounded-md border p-1.5 text-left ${
                      isSelected
                        ? 'border-sky-500 bg-sky-950/50'
                        : 'border-neutral-700 bg-neutral-900 hover:border-neutral-500'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-sm leading-none text-neutral-100">{displayChar(entry)}</span>
                      <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} aria-label={status} />
                    </div>
                    <div className="flex h-10 items-center justify-center overflow-hidden">
                      {preview ? (
                        <svg viewBox={preview.viewBox} preserveAspectRatio="xMidYMid meet" className="h-full w-full">
                          <g transform="scale(1,-1)">
                            <path d={preview.d} fill="#f5f5f5" fillRule="evenodd" />
                          </g>
                        </svg>
                      ) : (
                        <span className="text-[10px] text-neutral-600">—</span>
                      )}
                    </div>
                    <div className="space-y-0.5">
                      <div className="truncate text-[9px] leading-tight text-neutral-300">{entry.glyphName}</div>
                      <div className="truncate text-[8px] leading-tight text-neutral-500">
                        {entry.codepoints.length > 0 ? formatCodepoints(entry.codepoints) : 'internal'}
                      </div>
                      <div className={`text-[8px] leading-tight ${STATUS_TEXT[status]}`}>{status}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1.5 rounded-md border border-neutral-700 bg-neutral-900/60 p-2">
        {selectedEntry ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[11px] text-neutral-200">
                  {displayChar(selectedEntry)} · {selectedEntry.glyphName}
                </div>
                <div className="text-[10px] text-neutral-500">
                  {selectedEntry.codepoints.length > 0 ? formatCodepoints(selectedEntry.codepoints) : 'internal mark'} ·{' '}
                  <span className={STATUS_TEXT[selectedStatus]}>{selectedStatus}</span>
                </div>
              </div>
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[selectedStatus]}`} />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => onAssignCell(selectedEntry)}
                disabled={busy}
                title="Direct Mode A assignment; on a composed glyph this replaces components with the selected AI vectors."
                className="rounded-md bg-sky-700 px-2 py-1 text-[10px] font-medium hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Assign from AI
              </button>
              <button
                type="button"
                onClick={() => onSendToAI(selectedEntry.glyphName)}
                disabled={busy || !selectedGlyph}
                className="rounded-md bg-neutral-700 px-2 py-1 text-[10px] font-medium hover:bg-neutral-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Send to AI
              </button>
              {onDecompose && (selectedStatus === 'component' || selectedStatus === 'overridden') && (
                <button
                  type="button"
                  onClick={() => onDecompose(selectedEntry.glyphName)}
                  disabled={busy}
                  className="rounded-md bg-amber-700 px-2 py-1 text-[10px] font-medium hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Decompose
                </button>
              )}
            </div>
          </>
        ) : (
          <p className="text-[10px] text-neutral-500">Select a cell to assign AI artwork, send it back to Illustrator, or edit anchors.</p>
        )}
      </div>
    </section>
  );
}
