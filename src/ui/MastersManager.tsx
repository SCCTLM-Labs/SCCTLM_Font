import { getPresetByGlyphName, UNICODE_CATEGORIES } from '../data/unicode-presets';
import { useMemo, useState } from 'react';
import {
  AXIS_PRESETS,
  AXIS_TAG_RE,
  defaultLocation,
  limitAxesToMasters,
  type DesignAxis,
  type DesignInstance,
} from '../core/designspace-store';
import type { CompatibilityReport } from '../core/compatibility-checker';
import type { UfoGlyph } from '../core/types';
import type { TransformRequest, Zones } from '../core/transform';
import { TransformPanel } from './TransformPanel';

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
  onCloneMaster(name: string, styleName: string, location: Record<string, number>, transform: TransformRequest | null): void;
  /** Glyphs and alignment heights of the selected master, for the transform preview. */
  activeGlyphs: Record<string, UfoGlyph>;
  zones: Zones;
  /** Renames the selected master. */
  onRenameMaster(name: string): void;
  /** Shows the glyph in the drawing tab, in the given master. */
  onGoToGlyph(glyphName: string, master: string): void;
  /** Copies the glyph into the masters that lack it. */
  onCloneGlyph(glyphName: string): void;
  onRemoveMaster(name: string): void;
  onUpdateMasterLocation(name: string, location: Record<string, number>): void;
  onAutoFix(glyphName?: string): void;
  onDecomposeAll(glyphName: string): void;
  onPromoteLines(glyphName: string): void;
  onHarmonizeGroups(): void;
  /** Reads the project folder again and re-runs the check; absent until the project is saved. */
  onRecheck?(): void;
  onHighlightInAi?(glyphName: string): void;
  onUndo(): void;
  onRedo(): void;
  onSaveProject?(): void;
  onLoadProject?(): void;
  canHighlightInAi?: boolean;
}

const smallInputClass = 'sc-input mm-num-input';

const ISSUE_LABEL: Record<string, string> = {
  missingGlyph: 'Thiếu glyph',
  contourCount: 'Số đường bao',
  pointCount: 'Số điểm',
  segmentType: 'Loại segment',
  contourOrder: 'Thứ tự đường bao',
  winding: 'Hướng vòng',
  startPoint: 'Điểm bắt đầu',
  anchorParity: 'Anchor lệch',
  componentParity: 'Thành phần lệch',
  mixedComponentOutline: 'Trộn thành phần/outline',
};

const ISSUE_TITLE: Record<string, string> = {
  missingGlyph: 'Glyph bị thiếu ở một hoặc nhiều master.',
  contourCount: 'Số đường bao khác nhau giữa các master.',
  pointCount: 'Số điểm khác nhau giữa các master.',
  segmentType: 'Loại segment khác nhau giữa các master.',
  contourOrder: 'Thứ tự đường bao khác nhau giữa các master.',
  winding: 'Hướng vòng khác nhau giữa các master.',
  startPoint: 'Điểm bắt đầu khác nhau giữa các master.',
  anchorParity: 'Tên anchor khác nhau giữa các master.',
  componentParity: 'Cấu trúc thành phần khác nhau giữa các master.',
  mixedComponentOutline: 'Glyph trộn thành phần và outline đã tách.',
};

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
  activeGlyphs,
  zones,
  onRemoveMaster,
  onRenameMaster,
  onGoToGlyph,
  onCloneGlyph,
  onUpdateMasterLocation,
  onAutoFix,
  onDecomposeAll,
  onPromoteLines,
  onHarmonizeGroups,
  onRecheck,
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
  const [transform, setTransform] = useState<TransformRequest | null>(null);
  // null = the field shows the current name.
  const [renameText, setRenameText] = useState<string | null>(null);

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
      setAxisError('Tag trục phải gồm 4 ký tự ASCII và bắt đầu bằng chữ cái.');
      return;
    }
    if (axes.some((axis) => axis.tag.toLowerCase() === tag.toLowerCase())) {
      setAxisError(`Trục ${tag} đã tồn tại.`);
      return;
    }
    const min = Number(newAxisMin);
    const def = Number(newAxisDefault);
    const max = Number(newAxisMax);
    if (![min, def, max].every((value) => Number.isFinite(value))) {
      setAxisError('Min/Mặc định/Max của trục phải là số.');
      return;
    }
    if (!(min < max)) {
      setAxisError('Min của trục phải nhỏ hơn Max.');
      return;
    }
    if (def < min || def > max) {
      setAxisError('Mặc định của trục phải nằm giữa Min và Max.');
      return;
    }
    const name = newAxisName.trim() || tag;
    if (axes.some((axis) => axis.name.toLowerCase() === name.toLowerCase())) {
      setAxisError(`Tên trục "${name}" đã tồn tại.`);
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
    onCloneMaster(name, styleInput, effectiveCloneLocation, transform);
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
        <h2 className="sc-card-title">Masters &amp; trục biến thiên</h2>
        <div className="mm-head-actions">
          {onLoadProject && (
            <button
              type="button"
              onClick={onLoadProject}
              disabled={busy}
              className="btn btn-sm"
            >
              Mở dự án
            </button>
          )}
          {onSaveProject && (
            <button
              type="button"
              onClick={onSaveProject}
              disabled={busy}
              className="btn btn-primary btn-sm"
            >
              Lưu dự án (.designspace)
            </button>
          )}
        </div>
      </div>

      {/* Axes */}
      <div className="mm-section">
        <div className="mm-section-head">
          <h3 className="sc-section-label">Trục</h3>
          <span className="badge badge-muted">{axes.length} trục</span>
        </div>
        {axes.map((axis, index) => (
          <div key={axis.tag} className="mm-axis-row">
            <span className="mm-axis-tag">{axis.tag}</span>
            <label className="field">
              <span className="field-label">Tên</span>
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
              <span className="field-label">Mặc định</span>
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
              title="Xóa trục"
            >
              Xóa
            </button>
          </div>
        ))}
        {limitAxesToMasters(axes, masters).map((limited, index) => {
          const axis = axes[index]!;
          if (limited.min === axis.min && limited.max === axis.max) return null;
          return (
            <p key={axis.tag} className="mm-note">
              Font xuất ra: thanh {axis.name} chỉ kéo từ {limited.min} đến {limited.max}, đúng bằng các master.
            </p>
          );
        })}
        <hr className="mm-divider" />
        <div className="mm-axis-row">
          <label className="field">
            <span className="field-label">Mẫu</span>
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
              <option value="custom">tùy chỉnh…</option>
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
            <span className="field-label">Tên</span>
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
            <span className="field-label">Mặc định</span>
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
            Thêm trục
          </button>
        </div>
        {axisError && <p className="fs-xs text-err" style={{ margin: 0 }}>{axisError}</p>}
      </div>

      {/* Masters */}
      <div className="mm-section">
        <div className="mm-section-head">
          <h3 className="sc-section-label">Masters</h3>
          <span className="badge badge-muted">{masters.length} master</span>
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
                  onClick={() => {
                    setRenameText(null);
                    onSwitchMaster(master.name);
                  }}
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
                    title="Xóa master"
                    aria-label={`Xóa master ${master.name}`}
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
              Đang chọn: <b>{active.styleName || active.name}</b>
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
        {active && (
          <form
            className="mm-master-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (renameText !== null) onRenameMaster(renameText);
              setRenameText(null);
            }}
          >
            <label className="field">
              <span className="field-label">Tên master đang chọn</span>
              <input
                value={renameText ?? (active.styleName || active.name)}
                onChange={(e) => setRenameText(e.target.value)}
                disabled={busy}
                spellCheck={false}
                className="sc-input"
              />
            </label>
            <button type="submit" className="btn" disabled={busy || renameText === null}>
              Đổi tên
            </button>
          </form>
        )}
        <hr className="mm-divider" />
        <div className="mm-master-row">
          <label className="field">
            <span className="field-label">Nhân bản master thành</span>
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
            {transform?.slant ? 'Tạo font nghiêng' : 'Nhân bản Master'}
          </button>
        </div>
        {active && <TransformPanel glyphs={activeGlyphs} zones={zones} onChange={setTransform} />}
      </div>

      {/* Instances */}
      <div className="mm-section">
        <div className="mm-section-head">
          <h3 className="sc-section-label">Instance tĩnh có tên</h3>
          <button
            type="button"
            onClick={addInstance}
            disabled={busy}
            className="btn btn-sm"
          >
            Thêm instance
          </button>
        </div>
        {instances.length === 0 && (
          <p className="mm-note">Chưa có instance nào.</p>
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
              Xóa
            </button>
          </div>
        ))}
      </div>

      {/* Compatibility */}
      <div className="mm-section">
        <div className="mm-section-head">
          <div className="mm-compat-summary">
            <h3 className="sc-section-label">Tương thích điểm</h3>
            {compatibility && (
              <span className={`badge ${compatibility.ok ? 'badge-green' : 'badge-red'}`}>
                {compatibility.ok
                  ? `Tất cả ${compatibility.checkedGlyphs} glyph tương thích`
                  : `${incompatible.length} glyph không tương thích`}
              </span>
            )}
            {compatibility && (
              <span className={`badge ${compatibility.groupsCompatible ? 'badge-green' : 'badge-amber'}`}>
                {compatibility.groupsCompatible
                  ? 'groups.plist tương thích'
                  : `${compatibility.groupIssues.length} lỗi nhóm`}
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
              Tự sửa lỗi điểm (Auto-Fix)
            </button>
            <button
              type="button"
              onClick={onHarmonizeGroups}
              disabled={busy || !compatibility || compatibility.groupsCompatible}
              className="btn btn-blue btn-sm"
            >
              Đồng bộ nhóm
            </button>
            <button type="button" onClick={onRecheck} disabled={busy || !onRecheck} className="btn btn-sm">
              Kiểm tra lại
            </button>
            <button
              type="button"
              onClick={onUndo}
              disabled={busy || !canUndo}
              className="btn btn-sm"
            >
              Hoàn tác
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={busy || !canRedo}
              className="btn btn-sm"
            >
              Làm lại
            </button>
          </div>
        </div>
        {compatibility && !compatibility.groupsCompatible && (
          <ul className="warn-list">
            {compatibility.groupIssues.map((issue) => (
              <li key={issue.groupName}>
                Nhóm kerning &quot;{issue.groupName}&quot; khác nhau giữa các master.
              </li>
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
          Hiện tất cả glyph, kể cả badge tương thích
        </label>
        <div className="mm-glyph-list">
          {!compatibility && (
            <p className="mm-note">Thêm master thứ hai để kiểm tra tương thích điểm.</p>
          )}
          {compatibility && glyphRows.length === 0 && (
            <p className="mm-note text-green" style={{ color: 'var(--green-text)' }}>Không có glyph không tương thích.</p>
          )}
          {glyphRows.map((entry) => {
            const lacking = masters.filter((master) => !master.glyphs[entry.glyphName]);
            const category = getPresetByGlyphName(entry.glyphName)?.category ?? 'custom';
            const categoryLabel = UNICODE_CATEGORIES.find((item) => item.id === category)?.label ?? category;
            return (
            <div key={entry.glyphName} className="compat-row">
              <span className="compat-row-name">{entry.glyphName}</span>
              <span className="compat-row-where">
                Mục {categoryLabel}
                {lacking.length > 0 && ` · thiếu ở ${lacking.map((master) => master.styleName || master.name).join(', ')}`}
              </span>
              {entry.compatible ? (
                <span className="badge badge-green">✓ tương thích</span>
              ) : (
                entry.issues.map((issue) => (
                  <span
                    key={issue.kind}
                    className="compat-issue"
                    title={ISSUE_TITLE[issue.kind] ?? issue.message}
                  >
                    {ISSUE_LABEL[issue.kind] ?? issue.kind}
                  </span>
                ))
              )}
              {!entry.compatible && (
                <span className="compat-row-actions">
                  <button
                    type="button"
                    onClick={() => onGoToGlyph(entry.glyphName, lacking[0]?.name ?? activeMaster)}
                    disabled={busy}
                    className="btn btn-sm"
                  >
                    Đi tới chữ
                  </button>
                  {lacking.length > 0 && lacking.length < masters.length && (
                    <button
                      type="button"
                      onClick={() => onCloneGlyph(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-primary btn-sm"
                      title="Chép nét từ master đã có sang master còn thiếu để sửa tiếp"
                    >
                      Chép sang {lacking.map((master) => master.styleName || master.name).join(', ')}
                    </button>
                  )}
                  {entry.fixable.autoFix && (
                    <button
                      type="button"
                      onClick={() => onAutoFix(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-primary btn-sm"
                    >
                      Tự sửa
                    </button>
                  )}
                  {entry.fixable.decompose && (
                    <button
                      type="button"
                      onClick={() => onDecomposeAll(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-blue btn-sm"
                    >
                      Tách component tất cả master
                    </button>
                  )}
                  {entry.fixable.promoteLines && (
                    <button
                      type="button"
                      onClick={() => onPromoteLines(entry.glyphName)}
                      disabled={busy}
                      className="btn btn-amber btn-sm"
                    >
                      Nâng line → cubic
                    </button>
                  )}
                  {onHighlightInAi && (
                    <button
                      type="button"
                      onClick={() => onHighlightInAi(entry.glyphName)}
                      disabled={busy || !canHighlightInAi}
                      className="btn btn-sm"
                      title={canHighlightInAi ? 'Đánh dấu chỗ lệch trên artboard Illustrator' : 'Mở tài liệu Illustrator trước'}
                    >
                      Đánh dấu trên AI
                    </button>
                  )}
                </span>
              )}
            </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
