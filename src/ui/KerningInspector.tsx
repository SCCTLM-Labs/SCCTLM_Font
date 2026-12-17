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
  exact: 'badge ki-source-exact',
  'glyph-group': 'badge ki-source-glyph-group',
  'group-glyph': 'badge ki-source-group-glyph',
  'group-group': 'badge ki-source-group-group',
  none: 'badge ki-source-none',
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
    <label className="field">
      <span className="field-label">{label}</span>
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
        className="sc-input sc-number tabular"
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
    <div className="ki-wrap">
      <div className="ki-head">
        <h3 className="sc-card-title">Kerning &amp; metrics</h3>
        <div className="sc-row sc-row-tight">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            className="btn btn-sm"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            className="btn btn-sm"
          >
            Redo
          </button>
        </div>
      </div>

      <section className="ki-section">
        <h4 className="sc-section-label">Proofing string</h4>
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
          aria-label="Proofing string preset"
          className="sc-select"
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
          aria-label="Proofing text"
          className="sc-textarea"
        />
        <div className="sc-row sc-row-tight">
          <button
            type="button"
            onClick={() => onAddProofingString(text)}
            disabled={!text.trim() || customAlreadySaved}
            className="btn btn-blue btn-sm"
          >
            Save custom
          </button>
          {proofingStrings.length > 0 && (
            <span className="fs-xs muted">{proofingStrings.length} saved in lib.plist</span>
          )}
        </div>
        {proofingStrings.length > 0 && (
          <ul className="ki-saved-list">
            {proofingStrings.map((saved, index) => (
              <li key={`${index}-${saved}`}>
                <button
                  type="button"
                  onClick={() => onSelectText(saved)}
                  className="ki-saved-open"
                  title={saved}
                >
                  {saved}
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveProofingString(saved)}
                  className="ki-saved-remove"
                  aria-label={`Remove saved proofing string ${saved}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ki-section">
        <div className="ki-section-head">
          <h4 className="sc-section-label">Glyph metrics</h4>
          {selectedGlyphName && (
            <span className="mono fs-xs muted">
              {selectedGlyphName} {glyphChar(selectedGlyphName, glyphs)}
            </span>
          )}
        </div>
        <select
          value={selectedGlyphName ?? ''}
          onChange={(event) => onSelectGlyph(event.target.value)}
          aria-label="Selected glyph"
          className="sc-select"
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
            <div className="ki-metric-grid">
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
            <label className="ki-check-row">
              <input
                type="checkbox"
                checked={isMetricLocked(selectedGlyphData)}
                onChange={(event) => onSetMetricLock(selectedGlyphData.name, event.target.checked)}
                className="sc-check"
              />
              Lock composed glyph against automatic base propagation
            </label>
            <div className="sc-grid-2">
              <label className="field">
                <span className="field-label">Kern 1 group (left)</span>
                <select
                  value={leftGroup ?? ''}
                  onChange={(event) =>
                    onAssignGlyphToGroup(1, selectedGlyphData.name, event.target.value || null)
                  }
                  className="sc-select"
                >
                  <option value="">None</option>
                  {leftGroups.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Kern 2 group (right)</span>
                <select
                  value={rightGroup ?? ''}
                  onChange={(event) =>
                    onAssignGlyphToGroup(2, selectedGlyphData.name, event.target.value || null)
                  }
                  className="sc-select"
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
            <div className="sc-grid-2">
              <div className="sc-row sc-row-tight">
                <input
                  value={newLeftSuffix}
                  onChange={(event) => setNewLeftSuffix(event.target.value)}
                  placeholder="new kern1 suffix"
                  aria-label="New kern1 suffix"
                  className="sc-input grow"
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
                  className="btn btn-sm"
                  title="Create kern1 group"
                >
                  +
                </button>
              </div>
              <div className="sc-row sc-row-tight">
                <input
                  value={newRightSuffix}
                  onChange={(event) => setNewRightSuffix(event.target.value)}
                  placeholder="new kern2 suffix"
                  aria-label="New kern2 suffix"
                  className="sc-input grow"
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
                  className="btn btn-sm"
                  title="Create kern2 group"
                >
                  +
                </button>
              </div>
            </div>
          </>
        ) : (
          <p className="mm-note">No glyphs in workspace.</p>
        )}
      </section>

      <section className="ki-section">
        <h4 className="sc-section-label">Active pair</h4>
        {selectedPair && pairInfo ? (
          <>
            <div className="ki-pair-head">
              <span className="ki-pair-name">
                {glyphChar(selectedPair.left, glyphs)} {selectedPair.left} × {glyphChar(selectedPair.right, glyphs)}{' '}
                {selectedPair.right}
              </span>
              <span className={SOURCE_STYLE[pairInfo.match.source]}>
                {SOURCE_TEXT[pairInfo.match.source]}
              </span>
            </div>
            <div className="sc-row" style={{ alignItems: 'flex-end' }}>
              <div className="grow">
                <NumericField
                  key={`${selectedPair.left}\u0000${selectedPair.right}`}
                  label="Pair value (writes exact exception)"
                  value={pairInfo.match.value}
                  onCommit={(value) => onSetPairKern(selectedPair.left, selectedPair.right, value)}
                />
              </div>
              <span
                className={`ki-delta-pill ${
                  pairInfo.match.value > 0
                    ? 'is-positive'
                    : pairInfo.match.value < 0
                      ? 'is-negative'
                      : ''
                }`}
                aria-label={`Current pair kerning ${formatNumber(pairInfo.match.value)}`}
              >
                {pairInfo.match.value > 0 ? `+${formatNumber(pairInfo.match.value)}` : formatNumber(pairInfo.match.value)}
              </span>
              <button
                type="button"
                onClick={() => onRemovePairKern(selectedPair.left, selectedPair.right)}
                disabled={!pairInfo.hasExact}
                title="Remove the exact exception and fall back to group kerning"
                className="btn btn-sm"
                style={{ marginBottom: 1 }}
              >
                Remove exception
              </button>
            </div>
            {pairInfo.match.source !== 'exact' && pairInfo.match.source !== 'none' && pairInfo.match.leftKey && pairInfo.match.rightKey && (
              <p className="ki-inherit-note">
                Inherited from {pairInfo.match.leftKey} × {pairInfo.match.rightKey} ({formatNumber(pairInfo.match.value)}). Editing
                creates an exact exception.
              </p>
            )}
            {pairInfo.leftGroup && pairInfo.rightGroup && (
              <div className="ki-group-pair">
                <p className="ki-group-pair-name">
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
          <p className="mm-note">Click between two glyphs on the canvas to select a pair.</p>
        )}
      </section>

      <section className="ki-section">
        <h4 className="sc-section-label">Pair navigator</h4>
        <div className="pair-nav">
          {pairList.map((entry) => {
            const match = lookupKerning(entry.left, entry.right, kerning, groups);
            const isSelected =
              selectedPair !== null && selectedPair.left === entry.left && selectedPair.right === entry.right;
            const tone =
              match.source === 'exact'
                ? 'is-exact'
                : match.source !== 'none'
                  ? 'is-group'
                  : 'is-none';
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => onSelectPair(entry.left, entry.right)}
                title={`${entry.left} × ${entry.right} — ${formatNumber(match.value)} (${SOURCE_TEXT[match.source]})`}
                className={`pair-chip ${tone} ${isSelected ? 'is-selected' : ''}`}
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
