import { useEffect, useMemo, useState } from 'react';
import { findBeaks, findSerifs, measure, planTransform, transformGlyph, type TransformRequest, type Zones } from '../core/transform';
import type { UfoGlyph } from '../core/types';
import { contoursToPathData } from './path-data';

interface Props {
  /** Glyphs of the selected master. */
  glyphs: Record<string, UfoGlyph>;
  zones: Zones;
  /** null while "Biến đổi khi nhân bản" is off. */
  onChange(request: TransformRequest | null): void;
}

type Value = 'stem' | 'stroke' | 'length' | 'thickness';

function Slider(props: { label: string; value: number; min: number; max: number; onChange(value: number): void }) {
  const set = (text: string) => {
    const value = Number(text);
    if (text !== '' && Number.isFinite(value)) props.onChange(value);
  };
  return (
    <label className="tf-row">
      <span className="field-label">{props.label}</span>
      <input type="range" min={props.min} max={props.max} value={props.value} onChange={(e) => set(e.target.value)} />
      <input type="number" className="sc-input mm-input-sm" value={props.value} onChange={(e) => set(e.target.value)} />
    </label>
  );
}

function Check(props: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="ki-check-row">
      <input type="checkbox" className="sc-check" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  );
}

export function TransformPanel({ glyphs, zones, onChange }: Props) {
  const [on, setOn] = useState(false);
  // A value missing here means "as measured", i.e. unchanged.
  const [values, setValues] = useState<Partial<Record<Value, number>>>({});
  const [serifChoice, setSerifChoice] = useState<boolean | null>(null);
  const [showPoints, setShowPoints] = useState(true);
  const [italic, setItalic] = useState(false);
  const [angle, setAngle] = useState(10);
  const [compensate, setCompensate] = useState(true);
  const [scope, setScope] = useState<TransformRequest['scope']>('all');

  const found = useMemo(() => measure(glyphs, zones), [glyphs, zones]);
  const serifs = serifChoice ?? found.serif !== null;
  const serifBase = found.serif ?? {
    length: Math.round(zones.unitsPerEm * 0.04),
    thickness: Math.round(zones.unitsPerEm * 0.04),
  };
  const value: Record<Value, number> = {
    stem: values.stem ?? found.stem,
    stroke: values.stroke ?? found.stroke,
    length: values.length ?? serifBase.length,
    thickness: values.thickness ?? serifBase.thickness,
  };

  const request = useMemo<TransformRequest | null>(
    () =>
      on
        ? {
            stemDelta: value.stem - found.stem,
            strokeDelta: value.stroke - found.stroke,
            serifs,
            serifLength: serifs ? value.length - serifBase.length : 0,
            serifThickness: serifs ? value.thickness - serifBase.thickness : 0,
            slant: italic ? angle : 0,
            compensate,
            scope: italic ? 'all' : scope,
          }
        : null,
    [on, value.stem, value.stroke, value.length, value.thickness, found, serifs, italic, angle, compensate, scope],
  );
  useEffect(() => onChange(request), [request, onChange]);

  const preview = useMemo(() => {
    if (!request) return null;
    const drawn = (name: string) => (glyphs[name]?.contours.length ?? 0) > 0;
    let names = ['H', 'E', 'T', 'n', 'o'].filter(drawn);
    if (names.length === 0) names = Object.keys(glyphs).filter(drawn).slice(0, 4);
    if (names.length === 0) return null;
    const plan = planTransform(request, found);
    let x = 40;
    const letters = names.map((name) => {
      const before = glyphs[name]!;
      const after = transformGlyph(before, zones, plan, glyphs).glyph;
      const points = serifs
        ? [...findSerifs(before.contours, zones), ...findBeaks(before.contours, zones)].flatMap((serif) =>
            [serif.shoulder, ...serif.tips].map((i) => after.contours[serif.contour]!.points[i]!),
          )
        : [];
      const left = x;
      x += Math.max(after.advanceWidth, before.advanceWidth) + 60;
      return { name, before, after, points, left, inset: (after.advanceWidth - before.advanceWidth) / 2 };
    });
    const top = zones.ascender + 40;
    return { letters, box: `0 ${-top} ${x} ${top - zones.descender + 40}` };
  }, [request, glyphs, zones, found, serifs]);

  const set = (key: Value) => (next: number) => setValues((prev) => ({ ...prev, [key]: next }));
  const unit = zones.unitsPerEm;

  return (
    <div className="tf-panel">
      <Check label="Biến đổi khi nhân bản" checked={on} onChange={setOn} />
      {on && (
        <>
          <div className="tf-cols">
            <div>
              <h3 className="sc-section-label">Độ dày nét</h3>
              <Slider label="Stem (nét dọc)" value={value.stem} min={Math.round(unit * 0.01)} max={Math.max(Math.round(unit * 0.3), found.stem * 2)} onChange={set('stem')} />
              <Slider label="Stroke (nét ngang)" value={value.stroke} min={Math.round(unit * 0.01)} max={Math.max(Math.round(unit * 0.2), found.stroke * 2)} onChange={set('stroke')} />
            </div>
            <div>
              <h3 className="sc-section-label">Serif</h3>
              <Check label="Font có serif" checked={serifs} onChange={setSerifChoice} />
              {serifs && (
                <>
                  <Slider label="Độ dài serif" value={value.length} min={0} max={Math.max(Math.round(unit * 0.12), serifBase.length * 2)} onChange={set('length')} />
                  <Slider label="Độ dày serif" value={value.thickness} min={4} max={Math.max(Math.round(unit * 0.12), serifBase.thickness * 2)} onChange={set('thickness')} />
                  <Check label="Tô điểm serif" checked={showPoints} onChange={setShowPoints} />
                  {!found.serif && <p className="mm-note">Chưa nhận ra serif nào trên H, I, n, l.</p>}
                </>
              )}
            </div>
            <div>
              <h3 className="sc-section-label">Italic nhanh</h3>
              <Check label="Làm nghiêng" checked={italic} onChange={setItalic} />
              {italic && (
                <>
                  <Slider label="Góc nghiêng (độ, số âm = nghiêng trái)" value={angle} min={-30} max={45} onChange={(next) => setAngle(Math.max(-30, Math.min(45, next)))} />
                  <Check label="Bù độ dày nét dọc" checked={compensate} onChange={setCompensate} />
                  <p className="mm-note">Tạo một font nghiêng riêng từ mọi master; font đang mở không bị sửa.</p>
                </>
              )}
            </div>
          </div>
          {preview ? (
            <svg className="tf-stage" viewBox={preview.box} role="img" aria-label="Xem trước biến đổi">
              <g transform="scale(1 -1)">
                {preview.letters.map((letter) => (
                  <g key={letter.name} transform={`translate(${letter.left} 0)`}>
                    <path d={contoursToPathData(letter.after.contours)} fill="#fff" />
                    <path d={contoursToPathData(letter.before.contours)} transform={`translate(${letter.inset} 0)`} fill="none" stroke="#e31b23" strokeWidth={unit / 300} />
                    {showPoints && letter.points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={unit / 110} fill="#e31b23" />)}
                  </g>
                ))}
              </g>
            </svg>
          ) : (
            <p className="mm-note">Chưa có chữ nào được vẽ để xem trước.</p>
          )}
          <div className="sc-row sc-row-tight">
            <span className="fs-sm">Phạm vi</span>
            <select className="sc-select mm-input-sm tf-scope" value={italic ? 'all' : scope} disabled={italic} onChange={(e) => setScope(e.target.value as TransformRequest['scope'])}>
              <option value="all">Cả font</option>
              <option value="set">Bộ chữ đang xem</option>
              <option value="glyph">Chỉ chữ đang chọn</option>
            </select>
            <button type="button" className="btn btn-sm" onClick={() => { setValues({}); setAngle(10); }}>
              Đặt lại số
            </button>
            <span className="mm-note">Đường đỏ là bản gốc.</span>
          </div>
        </>
      )}
    </div>
  );
}
