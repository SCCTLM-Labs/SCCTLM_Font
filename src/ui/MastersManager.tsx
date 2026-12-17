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

const smallInputClass =
  'w-16 rounded-md border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-[11px] text-neutral-100 outline-none focus:border-sky-600';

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
    <section className="space-y-3 rounded-lg border border-neutral-700 bg-neutral-800/60 p-3 text-xs">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
          Masters &amp; variable axes
        </h2>
        <div className="flex gap-2">
          {onLoadProject && (
            <button
              type="button"
              onClick={onLoadProject}
              disabled={busy}
              className="rounded-md bg-neutral-700 px-2.5 py-1 text-[11px] font-medium hover:bg-neutral-600 disabled:opacity-40"
            >
              Load project
            </button>
          )}
          {onSaveProject && (
            <button
              type="button"
              onClick={onSaveProject}
              disabled={busy}
              className="rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-medium hover:bg-emerald-600 disabled:opacity-40"
            >
              Save project (.designspace)
            </button>
          )}
        </div>
      </div>

      {/* Axes */}
      <div className="space-y-2 rounded-md border border-neutral-700 bg-neutral-950/60 p-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Axes</h3>
          <span className="text-[10px] text-neutral-500">{axes.length} axis(es)</span>
        </div>
        {axes.map((axis, index) => (
          <div key={axis.tag} className="flex flex-wrap items-end gap-2 text-[10px] text-neutral-400">
            <span className="rounded bg-neutral-800 px-1.5 py-1 font-mono text-[11px] text-sky-300">
              {axis.tag}
            </span>
            <label className="space-y-0.5">
              Name
              <input
                value={axis.name}
                onChange={(e) => updateAxisField(index, { name: e.target.value })}
                className={`${smallInputClass} w-24`}
              />
            </label>
            <label className="space-y-0.5">
              Min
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
            <label className="space-y-0.5">
              Default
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
            <label className="space-y-0.5">
              Max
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
              className="rounded-md bg-neutral-700 px-2 py-1 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
              title="Remove axis"
            >
              Remove
            </button>
          </div>
        ))}
        <div className="flex flex-wrap items-end gap-2 border-t border-neutral-800 pt-2 text-[10px] text-neutral-400">
          <label className="space-y-0.5">
            Preset
            <select
              value={AXIS_PRESETS.some((preset) => preset.tag === newAxisTag) ? newAxisTag : 'custom'}
              onChange={(e) => applyAxisPreset(e.target.value)}
              className={`${smallInputClass} w-24`}
            >
              {AXIS_PRESETS.map((preset) => (
                <option key={preset.tag} value={preset.tag}>
                  {preset.tag} · {preset.name}
                </option>
              ))}
              <option value="custom">custom…</option>
            </select>
          </label>
          <label className="space-y-0.5">
            Tag
            <input
              value={newAxisTag}
              onChange={(e) => setNewAxisTag(e.target.value)}
              maxLength={4}
              className={`${smallInputClass} w-16 font-mono`}
            />
          </label>
          <label className="space-y-0.5">
            Name
            <input
              value={newAxisName}
              onChange={(e) => setNewAxisName(e.target.value)}
              className={`${smallInputClass} w-24`}
            />
          </label>
          <label className="space-y-0.5">
            Min
            <input
              type="number"
              value={newAxisMin}
              onChange={(e) => setNewAxisMin(e.target.value)}
              className={smallInputClass}
            />
          </label>
          <label className="space-y-0.5">
            Default
            <input
              type="number"
              value={newAxisDefault}
              onChange={(e) => setNewAxisDefault(e.target.value)}
              className={smallInputClass}
            />
          </label>
          <label className="space-y-0.5">
            Max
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
            className="rounded-md bg-sky-700 px-2.5 py-1 text-[11px] font-medium hover:bg-sky-600 disabled:opacity-40"
          >
            Add axis
          </button>
        </div>
        {axisError && <p className="text-[11px] text-red-400">{axisError}</p>}
      </div>

      {/* Masters */}
      <div className="space-y-2 rounded-md border border-neutral-700 bg-neutral-950/60 p-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Masters</h3>
          <span className="text-[10px] text-neutral-500">{masters.length} master(s)</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {masters.map((master) => {
            const isActive = master.name === activeMaster;
            return (
              <div
                key={master.name}
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  isActive
                    ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                    : 'border-neutral-700 bg-neutral-900 text-neutral-300'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSwitchMaster(master.name)}
                  className="text-left hover:underline"
                  title={formatLocation(master.location, axes)}
                >
                  {master.styleName || master.name}
                  <span className="ml-1 font-mono text-[10px] text-neutral-500">
                    {formatLocation(master.location, axes)}
                  </span>
                </button>
                {masters.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onRemoveMaster(master.name)}
                    disabled={busy}
                    className="ml-1 text-neutral-500 hover:text-red-400 disabled:opacity-40"
                    title="Remove master"
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {active && (
          <div className="flex flex-wrap items-end gap-2 text-[10px] text-neutral-400">
            <span className="pb-1 text-[11px] text-neutral-300">
              Active: {active.styleName || active.name}
            </span>
            {axes.map((axis) => (
              <label key={axis.tag} className="space-y-0.5">
                {axis.tag}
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
        <div className="flex flex-wrap items-end gap-2 border-t border-neutral-800 pt-2 text-[10px] text-neutral-400">
          <label className="space-y-0.5">
            Clone active as
            <input
              value={cloneName}
              onChange={(e) => setCloneName(e.target.value)}
              placeholder={active ? `${active.styleName || active.name} Copy` : 'Bold'}
              className={`${smallInputClass} w-32`}
            />
          </label>
          {axes.map((axis) => (
            <label key={axis.tag} className="space-y-0.5">
              {axis.tag}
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
            className="rounded-md bg-sky-700 px-2.5 py-1 text-[11px] font-medium hover:bg-sky-600 disabled:opacity-40"
          >
            Clone active master
          </button>
        </div>
      </div>

      {/* Instances */}
      <div className="space-y-2 rounded-md border border-neutral-700 bg-neutral-950/60 p-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            Named static instances
          </h3>
          <button
            type="button"
            onClick={addInstance}
            disabled={busy}
            className="rounded-md bg-neutral-700 px-2 py-1 text-[10px] font-medium hover:bg-neutral-600 disabled:opacity-40"
          >
            Add instance
          </button>
        </div>
        {instances.length === 0 && (
          <p className="text-[10px] text-neutral-500">No named instances yet.</p>
        )}
        {instances.map((instance, index) => (
          <div key={`${instance.name}-${index}`} className="flex flex-wrap items-end gap-2 text-[10px] text-neutral-400">
            <label className="space-y-0.5">
              Style
              <input
                value={instance.styleName}
                onChange={(e) => updateInstance(index, { styleName: e.target.value, name: e.target.value })}
                className={`${smallInputClass} w-24`}
              />
            </label>
            {axes.map((axis) => (
              <label key={axis.tag} className="space-y-0.5">
                {axis.tag}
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
              className="rounded-md bg-neutral-700 px-2 py-1 text-[10px] hover:bg-neutral-600"
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      {/* Compatibility */}
      <div className="space-y-2 rounded-md border border-neutral-700 bg-neutral-950/60 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
              Point compatibility
            </h3>
            {compatibility && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  compatibility.ok
                    ? 'bg-emerald-900/60 text-emerald-300'
                    : 'bg-red-950/70 text-red-300'
                }`}
              >
                {compatibility.ok
                  ? `All ${compatibility.checkedGlyphs} glyph(s) compatible`
                  : `${incompatible.length} incompatible glyph(s)`}
              </span>
            )}
            {compatibility && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] ${
                  compatibility.groupsCompatible
                    ? 'bg-emerald-900/40 text-emerald-300'
                    : 'bg-amber-950/70 text-amber-300'
                }`}
              >
                {compatibility.groupsCompatible
                  ? 'groups.plist compatible'
                  : `${compatibility.groupIssues.length} group issue(s)`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => onAutoFix()}
              disabled={busy || !compatibility || incompatible.length === 0}
              className="rounded-md bg-emerald-700 px-2.5 py-1 text-[10px] font-medium hover:bg-emerald-600 disabled:opacity-40"
            >
              Auto-Fix all
            </button>
            <button
              type="button"
              onClick={onHarmonizeGroups}
              disabled={busy || !compatibility || compatibility.groupsCompatible}
              className="rounded-md bg-sky-700 px-2.5 py-1 text-[10px] font-medium hover:bg-sky-600 disabled:opacity-40"
            >
              Harmonize groups
            </button>
            <button
              type="button"
              onClick={onUndo}
              disabled={busy || !canUndo}
              className="rounded-md bg-neutral-700 px-2.5 py-1 text-[10px] font-medium hover:bg-neutral-600 disabled:opacity-40"
            >
              Undo fix
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={busy || !canRedo}
              className="rounded-md bg-neutral-700 px-2.5 py-1 text-[10px] font-medium hover:bg-neutral-600 disabled:opacity-40"
            >
              Redo
            </button>
          </div>
        </div>
        {compatibility && !compatibility.groupsCompatible && (
          <ul className="list-disc space-y-1 rounded-md border border-amber-700/50 bg-amber-950/30 p-2 pl-5 text-[10px] text-amber-300">
            {compatibility.groupIssues.map((issue) => (
              <li key={issue.groupName}>{issue.message}</li>
            ))}
          </ul>
        )}
        <label className="flex items-center gap-2 text-[10px] text-neutral-400">
          <input
            type="checkbox"
            checked={showAllGlyphs}
            onChange={(e) => setShowAllGlyphs(e.target.checked)}
          />
          Show all glyphs including compatible badges
        </label>
        <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
          {!compatibility && (
            <p className="text-[11px] text-neutral-500">
              Add a second master to inspect point compatibility.
            </p>
          )}
          {compatibility && glyphRows.length === 0 && (
            <p className="text-[11px] text-emerald-400">No incompatible glyphs.</p>
          )}
          {glyphRows.map((entry) => (
            <div
              key={entry.glyphName}
              className="flex flex-wrap items-center gap-1.5 rounded-md border border-neutral-800 bg-neutral-900/70 px-2 py-1"
            >
              <span className="min-w-24 font-mono text-[11px] text-neutral-200">{entry.glyphName}</span>
              {entry.compatible ? (
                <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-[10px] text-emerald-300">
                  ✓ compatible
                </span>
              ) : (
                entry.issues.map((issue) => (
                  <span
                    key={issue.kind}
                    className="rounded bg-red-950/60 px-1.5 py-0.5 text-[10px] text-red-300"
                    title={issue.message}
                  >
                    {issue.kind}
                  </span>
                ))
              )}
              {!entry.compatible && (
                <span className="ml-auto flex flex-wrap gap-1">
                  {entry.fixable.autoFix && (
                    <button
                      type="button"
                      onClick={() => onAutoFix(entry.glyphName)}
                      disabled={busy}
                      className="rounded bg-emerald-800 px-1.5 py-0.5 text-[10px] hover:bg-emerald-700 disabled:opacity-40"
                    >
                      Auto-Fix
                    </button>
                  )}
                  {entry.fixable.decompose && (
                    <button
                      type="button"
                      onClick={() => onDecomposeAll(entry.glyphName)}
                      disabled={busy}
                      className="rounded bg-sky-800 px-1.5 py-0.5 text-[10px] hover:bg-sky-700 disabled:opacity-40"
                    >
                      Decompose in all masters
                    </button>
                  )}
                  {entry.fixable.promoteLines && (
                    <button
                      type="button"
                      onClick={() => onPromoteLines(entry.glyphName)}
                      disabled={busy}
                      className="rounded bg-amber-800 px-1.5 py-0.5 text-[10px] hover:bg-amber-700 disabled:opacity-40"
                    >
                      Promote line → cubic
                    </button>
                  )}
                  {onHighlightInAi && (
                    <button
                      type="button"
                      onClick={() => onHighlightInAi(entry.glyphName)}
                      disabled={busy || !canHighlightInAi}
                      className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] hover:bg-neutral-600 disabled:opacity-40"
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
