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
    <div className="space-y-2 rounded-md border border-neutral-700 bg-neutral-900/90 p-2 text-[11px] text-neutral-300">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-400">
            Variable preview
          </span>
          {activeMasterLabel && (
            <span className="rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400">
              master: {activeMasterLabel}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {instances.length > 0 && (
            <label className="flex items-center gap-1 text-[10px] text-neutral-400">
              Instance
              <select
                value={matchedInstance}
                disabled={disabled}
                onChange={(e) => {
                  const instance = instances.find((item) => item.name === e.target.value);
                  if (!instance) return;
                  onLocationChange({ ...location, ...instance.location });
                  onSelectInstance?.(instance);
                }}
                className="rounded-md border border-neutral-700 bg-neutral-950 px-2 py-1 text-[11px] text-neutral-100"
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
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
              animating ? 'bg-amber-700 text-white hover:bg-amber-600' : 'bg-sky-700 hover:bg-sky-600'
            }`}
          >
            {animating ? '■ Stop bounce' : '▶ Play / bounce'}
          </button>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {axes.map((axis) => {
          const value = location[axis.tag] ?? axis.default;
          return (
            <label key={axis.tag} className="flex items-center gap-2">
              <span className="w-20 shrink-0 font-mono text-[10px] text-neutral-400">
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
                className="h-1 flex-1 accent-sky-500"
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
                className="w-16 rounded-md border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-right font-mono text-[11px] text-neutral-100 outline-none focus:border-sky-600"
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
