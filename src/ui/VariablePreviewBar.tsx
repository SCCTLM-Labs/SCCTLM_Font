import type { DesignAxis, DesignInstance } from '../core/designspace-store';

export interface VariablePreviewBarProps {
  axes: DesignAxis[];
  location: Record<string, number>;
  onLocationChange(location: Record<string, number>): void;
  instances?: DesignInstance[];
  selectedInstance?: string | null;
  onSelectInstance?(instance: DesignInstance): void;
  animating: boolean;
  onToggleAnimate(): void;
  activeMasterLabel?: string;
  disabled?: boolean;
}

function matchesLocation(a: Record<string, number>, b: Record<string, number>, eps = 1e-4): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (Math.abs((a[key] ?? 0) - (b[key] ?? 0)) > eps) return false;
  }
  return true;
}

export function VariablePreviewBar({
  axes,
  location,
  onLocationChange,
  instances = [],
  selectedInstance,
  onSelectInstance,
  animating,
  onToggleAnimate,
  activeMasterLabel,
  disabled = false,
}: VariablePreviewBarProps) {
  if (axes.length === 0) return null;
  const matchedInstance =
    selectedInstance ??
    instances.find((instance) => matchesLocation(instance.location, location))?.name ??
    '';
  const activeInstance = instances.find((instance) => instance.name === matchedInstance);

  return (
    <div className="var-bar">
      <div className="var-bar-head">
        <div className="sc-row sc-row-tight">
          <span className="var-bar-title">Variable preview</span>
          {activeMasterLabel && (
            <span className="badge badge-muted mono">
              master: {activeMasterLabel}
            </span>
          )}
        </div>
        <div className="sc-row sc-row-tight">
          {instances.length > 0 && (
            <label className="var-instance">
              Instance
              <select
                className="sc-select"
                value={matchedInstance}
                disabled={disabled}
                onChange={(e) => {
                  const instance = instances.find((item) => item.name === e.target.value);
                  if (!instance) return;
                  onLocationChange({ ...location, ...instance.location });
                  onSelectInstance?.(instance);
                }}
              >
                <option value="">Custom</option>
                {instances.map((instance) => (
                  <option key={instance.name} value={instance.name}>
                    {instance.styleName || instance.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={onToggleAnimate}
            disabled={disabled}
            className={`btn btn-sm ${animating ? 'btn-amber' : 'btn-blue'}`}
          >
            {animating ? '■ Stop bounce' : '▶ Play / bounce'}
          </button>
        </div>
      </div>
      <div className="var-axis-list">
        {axes.map((axis) => {
          const value = location[axis.tag] ?? axis.default;
          return (
            <label key={axis.tag} className="var-axis-row">
              <span className="var-axis-name" title={`${axis.tag} · ${axis.name}`}>
                {axis.tag} · {axis.name}
              </span>
              <input
                type="range"
                min={axis.min}
                max={axis.max}
                step={1}
                value={value}
                disabled={disabled}
                onChange={(e) => {
                  onLocationChange({ ...location, [axis.tag]: Number(e.target.value) });
                  if (activeInstance) onSelectInstance?.(activeInstance);
                }}
                className="sc-range"
                aria-label={`${axis.name} axis`}
              />
              <input
                type="number"
                min={axis.min}
                max={axis.max}
                step={1}
                value={Math.round(value * 100) / 100}
                disabled={disabled}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  if (!Number.isFinite(raw)) return;
                  const clamped = Math.max(axis.min, Math.min(axis.max, raw));
                  onLocationChange({ ...location, [axis.tag]: clamped });
                }}
                className="sc-input sc-number"
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
