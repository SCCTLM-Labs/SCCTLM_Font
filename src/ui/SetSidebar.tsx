// The "Bộ chữ" tree of the drawing tab: the plain character sets, with "Dấu Việt" as a group
// holding every accented letter, one screen per mark, and the loose marks.

import { useState } from 'react';
import { UNICODE_CATEGORIES, type UnicodeCategoryId } from '../data/unicode-presets';
import { tr } from './i18n';

export const MARKS = [
  { id: 'acutecomb', label: 'Sắc' },
  { id: 'gravecomb', label: 'Huyền' },
  { id: 'hookabovecomb', label: 'Hỏi' },
  { id: 'tildecomb', label: 'Ngã' },
  { id: 'dotbelowcomb', label: 'Nặng' },
  { id: 'circumflexcomb', label: 'Mũ (â ê ô)' },
  { id: 'brevecomb', label: 'Trăng (ă)' },
  { id: 'horncomb', label: 'Móc (ơ ư)' },
] as const;

export type MarkId = (typeof MARKS)[number]['id'];

const RENAMED: Partial<Record<UnicodeCategoryId, string>> = { vietnamese: 'Tất cả (134)', dau: 'Dấu rời' };
const labelOf = (id: UnicodeCategoryId) => RENAMED[id] ?? UNICODE_CATEGORIES.find((c) => c.id === id)!.label;
const GROUPED: UnicodeCategoryId[] = ['vietnamese', 'dau'];

interface Props {
  category: UnicodeCategoryId;
  /** The mark whose screen is showing, or null while a character set is showing. */
  mark: MarkId | null;
  onCategory(id: UnicodeCategoryId): void;
  onMark(id: MarkId): void;
}

export function SetSidebar({ category, mark, onCategory, onMark }: Props) {
  const [open, setOpen] = useState(true);
  const plain = UNICODE_CATEGORIES.map((c) => c.id).filter((id) => !GROUPED.includes(id));

  const item = (key: string, label: string, on: boolean, pick: () => void) => (
    <button key={key} type="button" aria-pressed={on} className={`ug-category ${on ? 'on' : ''}`} onClick={pick}>
      {tr(label)}
    </button>
  );
  const set = (id: UnicodeCategoryId) => item(id, labelOf(id), mark === null && category === id, () => onCategory(id));

  return (
    <>
      <h2 className="sc-card-title">{tr('Bộ chữ')}</h2>
      <div className="ug-categories" role="group" aria-label="Danh mục bộ chữ">
        {set(plain[0]!)}
        <button type="button" className="ug-category ug-group" aria-expanded={open} onClick={() => setOpen(!open)}>
          {tr('Dấu Việt')} {open ? '▾' : '▸'}
        </button>
        {open && (
          <div className="ug-subsets">
            {set('vietnamese')}
            {MARKS.map((entry) => item(entry.id, entry.label, mark === entry.id, () => onMark(entry.id)))}
            {set('dau')}
          </div>
        )}
        {plain.slice(1).map(set)}
      </div>
    </>
  );
}
