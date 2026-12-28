import type { ReactNode } from 'react'
import { cx } from './controls'

/* ---------- DataTable ---------- */

export type Column<T> = { header: string; cell: (row: T) => ReactNode; className?: string }

export function DataTable<T>({ caption, columns, rows, rowKey, selectedKey, onSelect, loading, empty, compact }: {
  caption: string; columns: Column<T>[]; rows: T[]; rowKey: (r: T) => string
  selectedKey?: string; onSelect?: (r: T) => void; loading?: boolean; empty?: ReactNode; compact?: boolean
}) {
  const h = compact ? 'h-7' : 'h-8'
  return (
    <table className="w-full border-collapse text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead className="sticky top-0 bg-surface-sunken">
        <tr>{columns.map((c) => <th key={c.header} scope="col" className={cx('h-8 px-3 text-left text-xs font-semibold text-muted', c.className)}>{c.header}</th>)}</tr>
      </thead>
      <tbody>
        {loading
          ? [0, 1, 2].map((i) => (
              <tr key={i} aria-hidden className={h}>
                {columns.map((c) => <td key={c.header} className="px-3"><div className="h-3 animate-pulse rounded-sm bg-surface-sunken" /></td>)}
              </tr>
            ))
          : rows.length === 0
            ? <tr><td colSpan={columns.length}>{empty}</td></tr>
            : rows.map((r) => {
                const key = rowKey(r)
                const selected = key === selectedKey
                return (
                  <tr
                    key={key}
                    aria-selected={onSelect ? selected : undefined}
                    tabIndex={onSelect ? 0 : undefined}
                    onClick={onSelect && (() => onSelect(r))}
                    onKeyDown={onSelect && ((e) => e.key === 'Enter' && onSelect(r))}
                    className={cx(h, 'border-b border-border', onSelect && 'cursor-default hover:bg-surface-sunken', selected && 'bg-accent-subtle hover:bg-accent-subtle')}
                  >
                    {columns.map((c) => <td key={c.header} className={cx('px-3', c.className)}>{c.cell(r)}</td>)}
                  </tr>
                )
              })}
      </tbody>
    </table>
  )
}
