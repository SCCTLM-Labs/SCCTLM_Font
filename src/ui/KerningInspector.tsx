import { useEffect, useMemo, useState } from 'react';
import {
  CRITICAL_PAIRS,
  PROOFING_PRESETS,
  getProofingPreset,
} from '../data/proofing-presets';
import { findPresetByChar, getPresetByGlyphName, glyphNameForChar } from '../data/unicode-presets';
import {
  glyphSidebearings,
  lookupKerning,
  type GroupsMap,
  type KerningMap,
  type KerningSource,
} from '../core/glyph-layout';
import { isMetricLocked, type MetricField } from '../core/kerning-store';
import type { UfoGlyph } from '../core/types';
import type { SelectedPair } from './ProofingCanvas';

export interface KerningInspectorProps {
  glyphs: Record<string, UfoGlyph>;
  kerning: KerningMap;
  groups: GroupsMap;
  proofingStrings: readonly string[];
  text: string;
  selectedPair: SelectedPair | null;
  selectedGlyph: string | null;
  canUndo: boolean;
  canRedo: boolean;
  onSelectText(text: string): void;
  onAddProofingString(text: string): void;
  onRemoveProofingString(text: string): void;
  onSelectPair(left: string, right: string): void;
  onSelectGlyph(glyphName: string): void;
  onSetPairKern(left: string, right: string, value: number): void;
  onRemovePairKern(left: string, right: string): void;
  onSetGroupPairKern(leftGroup: string, rightGroup: string, value: number): void;
  onSetMetric(glyphName: string, field: MetricField, value: number): void;
  onAssignGlyphToGroup(side: 1 | 2, glyphName: string, groupName: string | null): void;
  onSetMetricLock(glyphName: string, locked: boolean): void;
  onUndo(): void;
  onRedo(): void;
}

const SOURCE_STYLE: Record<KerningSource, string> = {
  exact: 'bg-amber-900/60 text-amber-200',
  'glyph-group': 'bg-sky-900/60 text-sky-200',
  'group-glyph': 'bg-violet-900/60 text-violet-200',
  'group-group': 'bg-emerald-900/60 text-emerald-200',
  none: 'bg-neutral-800 text-neutral-400',
};
const SOURCE_TEXT: Record<KerningSource, string> = {
  exact: 'Exact exception',
  'glyph-group': 'Glyph › group',
  'group-glyph': 'Group › glyph',
  'group-group': 'Group › group',
  none: 'No kerning',
};

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function glyphChar(glyphName: string, glyphs: Record<string, UfoGlyph>): string {
  const glyph = glyphs[glyphName];
  if (glyph?.unicodes && glyph.unicodes.length > 0) {
    try {
      return String.fromCodePoint(glyph.unicodes[0]);
    } catch {
      // Fall through to preset lookup.
    }
  }
  const preset = getPresetByGlyphName(glyphName);
  if (preset?.char) return preset.char;
  return '?';
}

function charToGlyphName(char: string, glyphs: Record<string, UfoGlyph>): string {
  const cp = char.codePointAt(0);
  if (cp !== undefined) {
    for (const glyph of Object.values(glyphs)) {
      if (glyph.unicodes?.includes(cp)) return glyph.name;
    }
  }
  const preset = findPresetByChar(char);
  return preset ? preset.glyphName : glyphNameForChar(char);
}

function pairToGlyphNames(pairText: string, glyphs: Record<string, UfoGlyph>): { left: string; right: string } | null {
  const chars = Array.from(pairText.normalize('NFC'));
  if (chars.length !== 2) return null;
  return { left: charToGlyphName(chars[0], glyphs), right: charToGlyphName(chars[1], glyphs) };
}

function groupForGlyph(side: 1 | 2, glyphName: string, groups: GroupsMap): string | null {
  const prefix = side === 1 ? 'public.kern1.' : 'public.kern2.';
  for (const groupName of Object.keys(groups).sort()) {
    if (groupName.startsWith(prefix) && groups[groupName].includes(glyphName)) return groupName;
  }
  return null;
}

function NumericField({
  label,
  value,
  onCommit,
  disabled = false,
}: {
  label: string;
  value: number;
  onCommit(value: number): void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    setDraft(null);
  }, [value]);
  const commit = () => {
    if (draft === null) return;
    const parsed = Number(draft);
    if (Number.isFinite(parsed) && parsed !== value) onCommit(parsed);
    setDraft(null);
  };
  return (
    <label className="block space-y-1 text-[11px] text-neutral-400">
      {label}
      <input
        type="number"
        step="1"
        disabled={disabled}
        value={draft ?? formatNumber(value)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
        className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-sky-600 disabled:opacity-40"
      />
    </label>
  );
}

export function KerningInspector({
  glyphs,
  kerning,
  groups,
  proofingStrings,
  text,
  selectedPair,
  selectedGlyph,
  canUndo,
  canRedo,
  onSelectText,
  onAddProofingString,
  onRemoveProofingString,
  onSelectPair,
  onSelectGlyph,
  onSetPairKern,
  onRemovePairKern,
  onSetGroupPairKern,
  onSetMetric,
  onAssignGlyphToGroup,
  onSetMetricLock,
  onUndo,
  onRedo,
}: KerningInspectorProps) {
  const [newLeftSuffix, setNewLeftSuffix] = useState('');
  const [newRightSuffix, setNewRightSuffix] = useState('');

  const selectedGlyphName = selectedGlyph ?? Object.keys(glyphs).sort()[0] ?? null;
  const selectedGlyphData = selectedGlyphName ? glyphs[selectedGlyphName] ?? null : null;
  const metrics = useMemo(
    () => (selectedGlyphData ? glyphSidebearings(selectedGlyphData, glyphs) : { advance: 0, lsb: 0, rsb: 0, bounds: null }),
    [selectedGlyphData, glyphs],
  );

  const selectedOptionText = useMemo(() => {
    const preset = PROOFING_PRESETS.find((item) => item.text === text);
    if (preset) return `preset:${preset.id}`;
    const customIndex = proofingStrings.findIndex((item) => item === text);
    if (customIndex >= 0) return `custom:${customIndex}`;
    return '';
  }, [text, proofingStrings]);

  const pairInfo = useMemo(() => {
    if (!selectedPair) return null;
    const match = lookupKerning(selectedPair.left, selectedPair.right, kerning, groups);
    const leftGroup = groupForGlyph(1, selectedPair.left, groups);
    const rightGroup = groupForGlyph(2, selectedPair.right, groups);
    const hasExact = kerning[selectedPair.left]?.[selectedPair.right] !== undefined;
    return { match, leftGroup, rightGroup, hasExact };
  }, [selectedPair, kerning, groups]);

  const leftGroup = selectedGlyphName ? groupForGlyph(1, selectedGlyphName, groups) : null;
  const rightGroup = selectedGlyphName ? groupForGlyph(2, selectedGlyphName, groups) : null;
  const leftGroups = Object.keys(groups).filter((name) => name.startsWith('public.kern1.')).sort();
  const rightGroups = Object.keys(groups).filter((name) => name.startsWith('public.kern2.')).sort();

  const pairList = useMemo(() => {
    const entries: Array<{ key: string; label: string; left: string; right: string }> = [];
    const seen = new Set<string>();
    const add = (label: string, left: string, right: string) => {
      const key = `${left}\u0000${right}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ key, label, left, right });
    };
    for (const pairText of CRITICAL_PAIRS) {
      const names = pairToGlyphNames(pairText, glyphs);
      if (names) add(pairText, names.left, names.right);
    }
    const chars = Array.from((text ?? '').normalize('NFC'));
    for (let i = 0; i < chars.length - 1; i++) {
      const leftChar = chars[i];
      const rightChar = chars[i + 1];
      if (leftChar === '\n' || rightChar === '\n' || leftChar === ' ' || rightChar === ' ') continue;
      add(`${leftChar}${rightChar}`, charToGlyphName(leftChar, glyphs), charToGlyphName(rightChar, glyphs));
    }
    return entries;
  }, [glyphs, text]);

  const customAlreadySaved = proofingStrings.includes(text.trim()) && text.trim().length > 0;

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Kerning &amp; metrics</h3>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            className="rounded-md bg-neutral-700 px-2 py-1 text-[11px] font-medium hover:bg-neutral-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            className="rounded-md bg-neutral-700 px-2 py-1 text-[11px] font-medium hover:bg-neutral-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Redo
          </button>
        </div>
      </div>

      <section className="space-y-2 rounded-md border border-neutral-700 bg-neutral-800/40 p-2.5">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Proofing string</h4>
        <select
          value={selectedOptionText}
          onChange={(event) => {
            const value = event.target.value;
            if (value.startsWith('preset:')) {
              const preset = getProofingPreset(value.slice('preset:'.length));
              if (preset) onSelectText(preset.text);
            } else if (value.startsWith('custom:')) {
              const index = Number(value.slice('custom:'.length));
              if (proofingStrings[index] !== undefined) onSelectText(proofingStrings[index]);
            }
          }}
          className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-sky-600"
        >
          <option value="">Custom text…</option>
          {PROOFING_PRESETS.map((preset) => (
            <option key={preset.id} value={`preset:${preset.id}`}>
              {preset.label}
            </option>
          ))}
          {proofingStrings.map((saved, index) => (
            <option key={`custom-${index}`} value={`custom:${index}`}>
              Saved — {saved.length > 42 ? `${saved.slice(0, 42)}…` : saved}
            </option>
          ))}
        </select>
        <textarea
          value={text}
          onChange={(event) => onSelectText(event.target.value)}
          rows={3}
          spellCheck={false}
          className="w-full resize-y rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-100 outline-none focus:border-sky-600"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onAddProofingString(text)}
            disabled={!text.trim() || customAlreadySaved}
            className="rounded-md bg-sky-700 px-2 py-1 text-[11px] font-medium hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Save custom
          </button>
          {proofingStrings.length > 0 && (
            <span className="text-[10px] text-neutral-500">{proofingStrings.length} saved in lib.plist</span>
          )}
        </div>
        {proofingStrings.length > 0 && (
          <ul className="max-h-24 space-y-1 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900/60 p-1.5">
            {proofingStrings.map((saved, index) => (
              <li key={`${index}-${saved}`} className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onSelectText(saved)}
                  className="min-w-0 flex-1 truncate text-left text-[11px] text-neutral-300 hover:text-sky-300"
                  title={saved}
                >
                  {saved}
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveProofingString(saved)}
                  className="rounded px-1 text-[10px] text-red-300 hover:bg-red-900/50"
                  aria-label={`Remove saved proofing string ${saved}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-md border border-neutral-700 bg-neutral-800/40 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Glyph metrics</h4>
          {selectedGlyphName && (
            <span className="font-mono text-[11px] text-neutral-300">
              {selectedGlyphName} {glyphChar(selectedGlyphName, glyphs)}
            </span>
          )}
        </div>
        <select
          value={selectedGlyphName ?? ''}
          onChange={(event) => onSelectGlyph(event.target.value)}
          className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-sky-600"
        >
          {Object.keys(glyphs)
            .sort()
            .map((name) => (
              <option key={name} value={name}>
                {glyphChar(name, glyphs)} — {name}
              </option>
            ))}
        </select>
        {selectedGlyphData ? (
          <>
            <div className="grid grid-cols-3 gap-2">
              <NumericField
                key={`${selectedGlyphName}-lsb`}
                label="LSB"
                value={metrics.lsb}
                onCommit={(value) => onSetMetric(selectedGlyphData.name, 'lsb', value)}
              />
              <NumericField
                key={`${selectedGlyphName}-rsb`}
                label="RSB"
                value={metrics.rsb}
                onCommit={(value) => onSetMetric(selectedGlyphData.name, 'rsb', value)}
              />
              <NumericField
                key={`${selectedGlyphName}-width`}
                label="Width"
                value={metrics.advance}
                onCommit={(value) => onSetMetric(selectedGlyphData.name, 'width', value)}
              />
            </div>
            <label className="flex items-center gap-2 text-[11px] text-neutral-400">
              <input
                type="checkbox"
                checked={isMetricLocked(selectedGlyphData)}
                onChange={(event) => onSetMetricLock(selectedGlyphData.name, event.target.checked)}
                className="h-3.5 w-3.5 accent-amber-500"
              />
              Lock composed glyph against automatic base propagation
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-[11px] text-neutral-400">
                Kern 1 group (left)
                <select
                  value={leftGroup ?? ''}
                  onChange={(event) =>
                    onAssignGlyphToGroup(1, selectedGlyphData.name, event.target.value || null)
                  }
                  className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100"
                >
                  <option value="">None</option>
                  {leftGroups.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-neutral-400">
                Kern 2 group (right)
                <select
                  value={rightGroup ?? ''}
                  onChange={(event) =>
                    onAssignGlyphToGroup(2, selectedGlyphData.name, event.target.value || null)
                  }
                  className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100"
                >
                  <option value="">None</option>
                  {rightGroups.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex gap-1">
                <input
                  value={newLeftSuffix}
                  onChange={(event) => setNewLeftSuffix(event.target.value)}
                  placeholder="new kern1 suffix"
                  className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-100 outline-none focus:border-sky-600"
                />
                <button
                  type="button"
                  disabled={!newLeftSuffix.trim()}
                  onClick={() => {
                    const suffix = newLeftSuffix.trim();
                    if (!suffix) return;
                    onAssignGlyphToGroup(1, selectedGlyphData.name, `public.kern1.${suffix}`);
                    setNewLeftSuffix('');
                  }}
                  className="rounded-md bg-neutral-700 px-2 py-1 text-[11px] hover:bg-neutral-600 disabled:opacity-40"
                >
                  +
                </button>
              </div>
              <div className="flex gap-1">
                <input
                  value={newRightSuffix}
                  onChange={(event) => setNewRightSuffix(event.target.value)}
                  placeholder="new kern2 suffix"
                  className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-100 outline-none focus:border-sky-600"
                />
                <button
                  type="button"
                  disabled={!newRightSuffix.trim()}
                  onClick={() => {
                    const suffix = newRightSuffix.trim();
                    if (!suffix) return;
                    onAssignGlyphToGroup(2, selectedGlyphData.name, `public.kern2.${suffix}`);
                    setNewRightSuffix('');
                  }}
                  className="rounded-md bg-neutral-700 px-2 py-1 text-[11px] hover:bg-neutral-600 disabled:opacity-40"
                >
                  +
                </button>
              </div>
            </div>
          </>
        ) : (
          <p className="text-[11px] text-neutral-500">No glyphs in workspace.</p>
        )}
      </section>

      <section className="space-y-2 rounded-md border border-neutral-700 bg-neutral-800/40 p-2.5">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Active pair</h4>
        {selectedPair && pairInfo ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-neutral-200">
                {glyphChar(selectedPair.left, glyphs)} {selectedPair.left} × {glyphChar(selectedPair.right, glyphs)}{' '}
                {selectedPair.right}
              </span>
              <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${SOURCE_STYLE[pairInfo.match.source]}`}>
                {SOURCE_TEXT[pairInfo.match.source]}
              </span>
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <NumericField
                  key={`${selectedPair.left}\u0000${selectedPair.right}`}
                  label="Pair value (writes exact exception)"
                  value={pairInfo.match.value}
                  onCommit={(value) => onSetPairKern(selectedPair.left, selectedPair.right, value)}
                />
              </div>
              <button
                type="button"
                onClick={() => onRemovePairKern(selectedPair.left, selectedPair.right)}
                disabled={!pairInfo.hasExact}
                title="Remove the exact exception and fall back to group kerning"
                className="mb-0.5 rounded-md bg-neutral-700 px-2 py-1 text-[11px] hover:bg-neutral-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Remove exception
              </button>
            </div>
            {pairInfo.match.source !== 'exact' && pairInfo.match.source !== 'none' && pairInfo.match.leftKey && pairInfo.match.rightKey && (
              <p className="text-[10px] text-neutral-500">
                Inherited from {pairInfo.match.leftKey} × {pairInfo.match.rightKey} ({formatNumber(pairInfo.match.value)}). Editing
                creates an exact exception.
              </p>
            )}
            {pairInfo.leftGroup && pairInfo.rightGroup && (
              <div className="rounded-md border border-neutral-700 bg-neutral-900/50 p-2">
                <p className="mb-1 font-mono text-[10px] text-neutral-400">
                  Group pair: {pairInfo.leftGroup} × {pairInfo.rightGroup}
                </p>
                <NumericField
                  key={`${pairInfo.leftGroup}\u0000${pairInfo.rightGroup}`}
                  label="Group value"
                  value={kerning[pairInfo.leftGroup]?.[pairInfo.rightGroup] ?? 0}
                  onCommit={(value) => onSetGroupPairKern(pairInfo.leftGroup!, pairInfo.rightGroup!, value)}
                />
              </div>
            )}
          </>
        ) : (
          <p className="text-[11px] text-neutral-500">Click between two glyphs on the canvas to select a pair.</p>
        )}
      </section>

      <section className="space-y-1.5 rounded-md border border-neutral-700 bg-neutral-800/40 p-2.5">
        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Pair navigator</h4>
        <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
          {pairList.map((entry) => {
            const match = lookupKerning(entry.left, entry.right, kerning, groups);
            const isSelected =
              selectedPair !== null && selectedPair.left === entry.left && selectedPair.right === entry.right;
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => onSelectPair(entry.left, entry.right)}
                title={`${entry.left} × ${entry.right} — ${formatNumber(match.value)} (${SOURCE_TEXT[match.source]})`}
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
                  isSelected
                    ? 'bg-sky-700 text-white'
                    : match.source === 'exact'
                      ? 'bg-amber-900/50 text-amber-200 hover:bg-amber-800/60'
                      : match.source !== 'none'
                        ? 'bg-neutral-700 text-neutral-200 hover:bg-neutral-600'
                        : 'bg-neutral-800 text-neutral-400 hover:bg-neutral-700'
                }`}
              >
                {entry.label}
                {match.source !== 'none' ? ` ${formatNumber(match.value)}` : ''}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
