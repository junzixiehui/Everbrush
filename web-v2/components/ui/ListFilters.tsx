import { FieldSelect } from './FieldSelect';

export type FilterRow = Record<string, string | readonly string[] | null | undefined>;
export type FilterValues = Record<string, string>;

export function matchesFilters(row: FilterRow, values: FilterValues) {
  return Object.entries(values).every(([key, value]) => {
    if (!value) return true;
    const entry = row[key];
    if (key === 'content') return typeof entry === 'string' && entry.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase());
    return typeof entry === 'string' ? entry === value : entry?.includes(value) ?? false;
  });
}

export function ListFilters({ label, fields, rows, values, onChange }: {
  label: string; fields: Record<string, string>; rows: FilterRow[]; values: FilterValues; onChange: (values: FilterValues) => void;
}) {
  const set = (key: string, value: string) => onChange({ ...values, [key]: value });
  return <div className="list-filters" role="group" aria-label={label}>
    <label className="list-filter-search">内容
      <input type="search" placeholder="搜索标题或正文" value={values.content ?? ''} onChange={event => set('content', event.target.value)} />
    </label>
    {Object.entries(fields).map(([key, name]) => {
      const selected = values[key] ?? '';
      const options = [...new Set(rows.flatMap(row => row[key] ?? []).concat(selected).filter(Boolean))]
        .sort((left, right) => left.localeCompare(right, 'zh-CN'));
      return <FieldSelect key={key} label={name} value={selected} active={!!selected} onChange={value => set(key, value)}
        options={[{ value: '', label: '全部' }, ...options.map(value => ({ value, label: value }))]} />;
    })}
    {Object.values(values).some(Boolean) && <button type="button" className="quiet" onClick={() => onChange({})}>清空筛选</button>}
  </div>;
}
