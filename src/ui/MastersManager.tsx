import { useMemo, useState } from 'react';
import {
  AXIS_PRESETS,
  AXIS_TAG_RE,
  defaultLocation,
  type DesignAxis,
  type DesignInstance,
} from '../core/designspace-store';
import type { CompatibilityReport } from '../core/compatibility-checker';
import type { UfoGlyph } from '../core/types';

export interface MasterManagerMaster {
  name: string;
  styleName: string;
  location: Record<string, number>;
  glyphs: Record<string, UfoGlyph>;
  groups?: Record<string, string[]>;
}

export interface MastersManagerProps {
  axes: DesignAxis[];
  masters: MasterManagerMaster[];
  instances: DesignInstance[];
  activeMaster: string;
  compatibility: CompatibilityReport | null;
  busy?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onAxesChange(axes: DesignAxis[]): void;
  onInstancesChange(instances: DesignInstance[]): void;
  onSwitchMaster(name: string): void;
  onCloneMaster(name: string, styleName: string, location: Record<string, number>): void;
  onRemoveMaster(name: string): void;
  onUpdateMasterLocation(name: string, location: Record<string, number>): void;
  onAutoFix(glyphName?: string): void;
  onDecomposeAll(glyphName: string): void;
  onPromoteLines(glyphName: string): void;
  onHarmonizeGroups(): void;
  onHighlightInAi?(glyphName: string): void;
  onUndo(): void;
  onRedo(): void;
  onSaveProject?(): void;
  onLoadProject?(): void;
  canHighlightInAi?: boolean;
}

const smallInputClass = 'sc-input mm-num-input';

function formatLocation(location: Record<string, number>, axes: DesignAxis[]): string {
  return axes
    .map((axis) => `${axis.tag} ${Math.round((location[axis.tag] ?? axis.default) * 100) / 100}`)
    .join(' · ');
}

function uniqueMasterName(base: string, masters: readonly MasterManagerMaster[]): string {
  const taken = new Set(masters.map((master) => master.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} ${Date.now()}`;
}

export function MastersManager({
  axes,
  masters,
  instances,
  activeMaster,
  compatibility,
  busy = false,
  canUndo,
  canRedo,
  onAxesChange,
  onInstancesChange,
  onSwitchMaster,
  onCloneMaster,
  onRemoveMaster,
  onUpdateMasterLocation,
  onAutoFix,
  onDecomposeAll,
  onPromoteLines,
  onHarmonizeGroups,
  onHighlightInAi,
  onUndo,
  onRedo,
  onSaveProject,
  onLoadProject,
  canHighlightInAi = false,
}: MastersManagerProps) {
  const active = masters.find((master) => master.name === activeMaster) ?? masters[0];
  const [axisError, setAxisError] = useState('');
  const [newAxisTag, setNewAxisTag] = useState('wdth');
  const [newAxisName, setNewAxisName] = useState('Width');
  const [newAxisMin, setNewAxisMin] = useState('75');
  const [newAxisDefault, setNewAxisDefault] = useState('100');
  const [newAxisMax, setNewAxisMax] = useState('125');
  const [cloneName, setCloneName] = useState('');
  const [cloneLocation, setCloneLocation] = useState<Record<string, number>>({});
  const [showAllGlyphs, setShowAllGlyphs] = useState(false);

  const cloneDefaultLocation = useMemo(() => {
    if (!active) return defaultLocation(axes);
    const base: Record<string, number> = {};
    for (const axis of axes) {
      const current = active.location[axis.tag] ?? axis.default;
      // Offer the opposite end of the axis by default so Light/Bold pairs are one click away.
      if (current <= axis.min + 1e-6 && axis.max > current) base[axis.tag] = axis.max;
      else if (current >= axis.max - 1e-6 && axis.min < current) base[axis.tag] = axis.min;
      else base[axis.tag] = current;
    }
    return base;
  }, [active, axes]);

  const effectiveCloneLocation = useMemo(() => {
    const out: Record<string, number> = {};
    for (const axis of axes) {
      out[axis.tag] = cloneLocation[axis.tag] ?? cloneDefaultLocation[axis.tag] ?? axis.default;
    }
    return out;
  }, [axes, cloneLocation, cloneDefaultLocation]);

  const incompatible = compatibility?.incompatibleGlyphs ?? [];
  const glyphRows = useMemo(() => {
    if (!compatibility) return [];
    const names = showAllGlyphs ? Object.keys(compatibility.glyphs).sort() : incompatible;
    return names.map((name) => compatibility.glyphs[name]).filter((entry) => entry !== undefined);
  }, [compatibility, incompatible, showAllGlyphs]);

  const handleAddAxis = () => {
    const tag = newAxisTag.trim();
    if (!AXIS_TAG_RE.test(tag)) {
      setAxisError('Axis tag must be 4 ASCII characters starting with a letter.');
      return;
    }
    if (axes.some((axis) => axis.tag.toLowerCase() === tag.toLowerCase())) {
      setAxisError(`Axis ${tag} already exists.`);
      return;
    }
    const min = Number(newAxisMin);
    const def = Number(newAxisDefault);
    const max = Number(newAxisMax);
    if (![min, def, max].every((value) => Number.isFinite(value))) {
      setAxisError('Axis min/default/max must be numbers.');
      return;
    }
    if (!(min < max)) {
      setAxisError('Axis min must be less than max.');
      return;
    }
    if (def < min || def > max) {
      setAxisError('Axis default must lie between min and max.');
      return;
    }
    const name = newAxisName.trim() || tag;
    if (axes.some((axis) => axis.name.toLowerCase() === name.toLowerCase())) {
      setAxisError(`Axis name "${name}" already exists.`);
      return;
    }
    setAxisError('');
    onAxesChange([...axes, { tag, name, min, default: def, max }]);
  };

  const applyAxisPreset = (tag: string) => {
    setNewAxisTag(tag);
    if (tag === 'custom') return;
    const preset = AXIS_PRESETS.find((axis) => axis.tag === tag);
    if (!preset) return;
    setNewAxisName(preset.name);
    setNewAxisMin(String(preset.min));
    setNewAxisDefault(String(preset.default));
    setNewAxisMax(String(preset.max));
  };

  const updateAxisField = (index: number, patch: Partial<DesignAxis>) => {
    const next = axes.map((axis, i) => (i === index ? { ...axis, ...patch } : axis));
    onAxesChange(next);
  };

  const handleClone = () => {
    if (!active) return;
    const styleInput = cloneName.trim() || `${active.styleName || active.name} Copy`;
    const name = uniqueMasterName(styleInput, masters);
    onCloneMaster(name, styleInput, effectiveCloneLocation);
    setCloneName('');
    setCloneLocation({});
  };

  const updateInstance = (index: number, patch: Partial<DesignInstance>) => {
    onInstancesChange(instances.map((instance, i) => (i === index ? { ...instance, ...patch } : instance)));
  };

  const addInstance = () => {
    const baseName = 'New Style';
    let name = baseName;
    let counter = 2;
    while (instances.some((instance) => instance.name === name || instance.styleName === name)) {
      name = `${baseName} ${counter++}`;
    }
    onInstancesChange([
      ...instances,
      {
        name,
        styleName: name,
        location: active ? { ...active.location } : defaultLocation(axes),
      },
    ]);
  };

  return (
    <section className="sc-card mm-wrap">
      <div className="sc-card-head">
        <h2 className="sc-card-title">Masters &amp; variable axes</h2>
        <div className="mm-head-actions">
          {onLoadProject && (
            <button
              type="button"
              onClick={onLoadProject}
              disabled={busy}
              className="btn btn-sm"
            >
              Load project
            </button>
          )}
          {onSaveProject && (
            <button
              type="button"
              onClick={onSaveProject}
              disabled={busy}
              className="btn btn-primary btn-sm"
            >
              Save project (.designspace)
            </button>
          )}
        </div>
      </div>

      {/* Axes */}
      <div className="mm-section">
        <div className="mm-section-head">
          <h3 className="sc-section-label">Axes</h3>
          <span className="badge badge-muted">{axes.length} axis(es)</span>
        </div>
        {axes.map((axis, index) => (
          <div key={axis.tag} className="mm-axis-row">
            <span className="mm-axis-tag">{axis.tag}</span>
            <label className="field">
              <span className="field-label">Name</span>
              <input
                value={axis.name}
                onChange={(e) => updateAxisField(index, { name: e.target.value })}
                className="sc-input mm-input-sm mm-name-input"
              />
            </label>
            <label className="field">
              <span className="field-label">Min</span>
              <input
                type="number"
                value={axis.min}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isFinite(value)) updateAxisField(index, { min: value });
                }}
                className={smallInputClass}
              />
            </label>
            <label className="field">
              <span className="field-label">Default</span>
              <input
                type="number"
                value={axis.default}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isFinite(value)) updateAxisField(index, { default: value });
                }}
                className={smallInputClass}
              />
            </label>
            <label className="field">
              <span className="field-label">Max</span>
              <input
                type="number"
                value={axis.max}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isFinite(value)) updateAxisField(index, { max: value });
                }}
                className={smallInputClass}
              />
            </label>
            <button
              type="button"
              onClick={() => onAxesChange(axes.filter((_, i) => i !== index))}
              disabled={axes.length <= 1 || busy}
              className="btn btn-danger btn-sm"
              title="Remove axis"
            >
              Remove
            </button>
          </div>
        ))}
        <hr className="mm-divider" />
        <div className="mm-axis-row">
          <label className="field">
            <span className="field-label">Preset</span>
            <select
              value={AXIS_PRESETS.some((preset) => preset.tag === newAxisTag) ? newAxisTag : 'custom'}
              onChange={(e) => applyAxisPreset(e.target.value)}
              className="sc-select mm-input-sm mm-name-input"
            >
              {AXIS_PRESETS.map((preset) => (
                <option key={preset.tag} value={preset.tag}>
                  {preset.tag} · {preset.name}
                </option>
              ))}
              <option value="custom">custom…</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Tag</span>
            <input
              value={newAxisTag}
              onChange={(e) => setNewAxisTag(e.target.value)}
              maxLength={4}
              className="sc-input mm-input-sm mm-num-input mono"
            />
          </label>
          <label className="field">
            <span className="field-label">Name</span>
            <input
              value={newAxisName}
              onChange={(e) => setNewAxisName(e.target.value)}
              className="sc-input mm-input-sm mm-name-input"
            />
          </label>
          <label className="field">
            <span className="field-label">Min</span>
            <input
              type="number"
              value={newAxisMin}
              onChange={(e) => setNewAxisMin(e.target.value)}
              className={smallInputClass}
            />
          </label>
          <label className="field">
            <span className="field-label">Default</span>
            <input
              type="number"
              value={newAxisDefault}
              onChange={(e) => setNewAxisDefault(e.target.value)}
              className={smallInputClass}
            />
          </label>
          <label className="field">
            <span className="field-label">Max</span>
            <input
              type="number"
              value={newAxisMax}
              onChange={(e) => setNewAxisMax(e.target.value)}
              className={smallInputClass}
            />
          </label>
          <button
            type="button"
            onClick={handleAddAxis}
            disabled={busy}
            className="btn btn-blue btn-sm"
          >
            Add axis
          </button>
        </div>
        {axisError && <p className="fs-xs text-err" style={{ margin: 0 }}>{axisError}</p>}
      </div>

      {/* Masters */}
      <div className="mm-section">
        <div className="mm-section-head">
          <h3 className="sc-section-label">Masters</h3>
          <span className="badge badge-muted">{masters.length} master(s)</span>
        </div>
        <div className="mm-master-chips">
          {masters.map((master) => {
            const isActive = master.name === activeMaster;
            return (
              <div
                key={master.name}
                className={`master-chip ${isActive ? 'is-active' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => onSwitchMaster(master.name)}
                  className="master-chip-main"
                  title={formatLocation(master.location, axes)}
                >
                  {master.styleName || master.name}
                  <span className="master-chip-loc">
                    {formatLocation(master.location, axes)}
                  </span>
                </button>
                {masters.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onRemoveMaster(master.name)}
                    disabled={busy}
                    className="master-chip-remove"
                    title="Remove master"
                    aria-label={`Remove master ${master.name}`}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {active && (
          <div className="mm-master-row">
            <span className="fs-sm" style={{ paddingBottom: 4 }}>
              Active: <b>{active.styleName || active.name}</b>
            </span>
            {axes.map((axis) => (
              <label key={axis.tag} className="field">
                <span className="field-label">{axis.tag}</span>
                <input
                  type="number"
                  value={active.location[axis.tag] ?? axis.default}
                  disabled={busy}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (!Number.isFinite(value)) return;
                    onUpdateMasterLocation(active.name, { ...active.location, [axis.tag]: value });
                  }}
                  className={smallInputClass}
                />
              </label>
            ))}
          </div>
        )}
        <hr className="mm-divider" />
        <div className="mm-master-row">
          <label className="field">
            <span className="field-label">Clone active as</span>
            <input
              value={cloneName}
              onChange={(e) => setCloneName(e.target.value)}
              placeholder={active ? `${active.styleName || active.name} Copy` : 'Bold'}
              className="sc-input mm-input-sm mm-grid-name"
            />
          </label>
          {axes.map((axis) => (
            <label key={axis.tag} className="field">
              <span className="field-label">{axis.tag}</span>
              <input
                type="number"
                value={effectiveCloneLocation[axis.tag] ?? axis.default}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (!Number.isFinite(value)) return;
                  setCloneLocation((prev) => ({ ...prev, [axis.tag]: value }));
                }}
                className={smallInputClass}
              />
            </label>
          ))}
          <button
            type="button"
            onClick={handleClone}
            disabled={busy || !active}
            className="btn btn-blue btn-sm"
          >
            Clone active master
          </button>
        </div>
      </div>

      {/* Instances */}
      <div className="mm-section">
        <div className="mm-section-head">
          <h3 className="sc-section-label">Named static instances</h3>
          <button
            type="button"
            onClick={addInstance}
            disabled={busy}
            className="btn btn-sm"
          >
            Add instance
          </button>
        </div>
        {instances.length === 0 && (
          <p className="mm-note">No named instances yet.</p>
        )}
        {instances.map((instance, index) => (
          <div key={`${instance.name}-${index}`} className="mm-master-row">
            <label className="field">
              <span className="field-label">Style</span>
              <input
                value={instance.styleName}
                onChange={(e) => updateInstance(index, { styleName: e.target.value, name: e.target.value })}
                className="sc-input mm-input-sm mm-name-input"
              />
            </label>
            {axes.map((axis) => (
              <label key={axis.tag} className="field">
                <span className="field-label">{axis.tag}</span>
                <input
                  type="number"
                  value={instance.location[axis.tag] ?? axis.default}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (!Number.isFinite(value)) return;
                    updateInstance(index, {
                      location: { ...instance.location, [axis.tag]: value },
                    });
                  }}
                  className={smallInputClass}
                />
              </label>
            ))}
            <button
              type="button"
              onClick={() => onInstancesChange(instances.filter((_, i) => i !== index))}
              className="btn btn-danger btn-sm"
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      {/* Compatibility */}
      <div className="mm-section">
        <div className="mm-section-head">
          <div className="mm-compat-summary">
            <h3 className="sc-section-label">Point compatibility</h3>
            {compatibility && (
              <span className={`badge ${compatibility.ok ? 'badge-green' : 'badge-red'}`}>
                {compatibility.ok
                  ? `All ${compatibility.checkedGlyphs} glyph(s) compatible`
                  : `${incompatible.length} incompatible glyph(s)`}
              </span>
            )}
            {compatibility && (
              <span className={`badge ${compatibility.groupsCompatible ? 'badge-green' : 'badge-amber'}`}>
                {compatibility.groupsCompatible
                  ? 'groups.plist compatible'
                  : `${compatibility.groupIssues.length} group issue(s)`}
              </span>
            )}
          </div>
          <div className="mm-compat-actions">
            <button
              type="button"
              onClick={() => onAutoFix()}
              disabled={busy || !compatibility || incompatible.length === 0}
              className="btn btn-primary btn-sm"
            >
              Auto-Fix all
            </button>
            <button
              type="button"
              onClick={onHarmonizeGroups}
              disabled={busy || !compatibility || compatibility.groupsCompatible}
              className="btn btn-blue btn-sm"
            >
              Harmonize groups
            </button>
            <button
              type="button"
              onClick={onUndo}
              disabled={busy || !canUndo}
              className="btn btn-sm"
            >
              Undo fix
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={busy || !canRedo}
              className="btn btn-sm"
            >
              Redo
            </button>
          </div>
        </div>
        {compatibility && !compatibility.groupsCompatible && (
          <ul className="warn-list">
            {compatibility.groupIssues.map((issue) => (
              <li key={issue.groupName}>{issue.message}</li>
            ))}
          </ul>
        )}
        <label className="ki-check-row">
          <input
            type="checkbox"
            checked={showAllGlyphs}
            onChange={(e) => setShowAllGlyphs(e.target.checked)}
            className="sc-check"
          />
          Show all glyphs including compatible badges
        </label>
        <div className="mm-glyph-list">
          {!compatibility && (
            <p className="mm-note">Add a second master to inspect point compatibility.</p>
          )}
          {compatibility && glyphRows.length === 0 && (
            <p className="mm-note text-green" style={{ color: 'var(--green-text)' }}>No incompatible glyphs.</p>
          )}
          {glyphRows.map((entry) => (
            <div key={entry.glyphName} className="compat-row">
              <span className="compat-row-name">{entry.glyphName}</span>
              {entry.compatible ? (
                <span className="badge badge-green">✓ compatible</span>
              ) : (
                entry.issues.map((issue) => (
                  <span key={issue.kind} className="compat-issue" title={issue.message}>
                    {issue.kind}
                  </span>
                ))
              )}
              {!entry.compatible && (
                <span className="compat-row-actions">
                  {entry.fixable.autoFix && (
                    <button
                      type="button"
                      onClick={() => onAutoFix(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-primary btn-sm"
                    >
                      Auto-Fix
                    </button>
                  )}
                  {entry.fixable.decompose && (
                    <button
                      type="button"
                      onClick={() => onDecomposeAll(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-blue btn-sm"
                    >
                      Decompose in all masters
                    </button>
                  )}
                  {entry.fixable.promoteLines && (
                    <button
                      type="button"
                      onClick={() => onPromoteLines(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-amber btn-sm"
                    >
                      Promote line → cubic
                    </button>
                  )}
                  {onHighlightInAi && (
                    <button
                      type="button"
                      onClick={() => onHighlightInAi(entry.glyphName)}
                      disabled={busy || !canHighlightInAi}
                      className="btn btn-sm"
                      title={canHighlightInAi ? 'Highlight mismatch on Illustrator artboard' : 'Open an Illustrator document first'}
                    >
                      Highlight in AI
                    </button>
                  )}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
