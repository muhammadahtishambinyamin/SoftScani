import React, { useEffect, useMemo, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faChevronLeft,
  faChevronRight,
  faInbox,
  faMagnifyingGlass,
  faSpinner
} from '@fortawesome/free-solid-svg-icons';

export interface DataGridColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right' | 'center';
  render: (row: T) => React.ReactNode;
}

interface DataGridTemplateProps<T> {
  columns: DataGridColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  emptyMessage?: string;
  searchableText?: (row: T) => string;
  searchPlaceholder?: string;
  filterControls?: React.ReactNode;
  defaultPageSize?: number;
  rowClassName?: (row: T) => string;
}

export function DataGridTemplate<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  emptyMessage = 'No records available.',
  searchableText,
  searchPlaceholder = 'Search records...',
  filterControls,
  defaultPageSize = 10,
  rowClassName
}: DataGridTemplateProps<T>) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [page, setPage] = useState(1);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !searchableText) return rows;
    return rows.filter((row) => searchableText(row).toLowerCase().includes(q));
  }, [rows, searchQuery, searchableText]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));

  useEffect(() => {
    setPage(1);
  }, [searchQuery, pageSize, rows.length]);

  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pageRows = filteredRows.slice(startIdx, startIdx + pageSize);

  return (
    <div className="dynamics-card overflow-hidden">
      {(searchableText || filterControls) && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 bg-dynamics-rail/70 border-b border-dynamics-border">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[200px]">
            {searchableText && (
              <div className="relative w-full sm:w-64">
                <FontAwesomeIcon
                  icon={faMagnifyingGlass}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-dynamics-textMuted pointer-events-none"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="dynamics-input pl-8 py-1.5 text-xs"
                />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">{filterControls}</div>
          </div>
          <div className="flex items-center gap-2 text-xs text-dynamics-textMuted shrink-0">
            <span>Rows:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="dynamics-input w-auto py-1 text-xs"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="bg-dynamics-rail border-b border-dynamics-border text-xs font-semibold text-dynamics-textMuted uppercase tracking-wide">
              {columns.map((col) => (
                <th
                  key={col.key}
                  className={`px-3.5 py-2.5 whitespace-nowrap ${
                    col.align === 'right'
                      ? 'text-right'
                      : col.align === 'center'
                      ? 'text-center'
                      : 'text-left'
                  }`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-dynamics-border">
            {loading ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8 text-center text-dynamics-textMuted">
                  <FontAwesomeIcon icon={faSpinner} spin className="mr-2 text-dynamics-blue" />
                  Loading records...
                </td>
              </tr>
            ) : pageRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8 text-center text-dynamics-textMuted">
                  <FontAwesomeIcon icon={faInbox} className="mr-2" />
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              pageRows.map((row) => (
                <tr key={rowKey(row)} className={`hover:bg-dynamics-canvas transition-colors ${rowClassName ? rowClassName(row) : ''}`}>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-3.5 py-2.5 whitespace-nowrap ${
                        col.align === 'right'
                          ? 'text-right'
                          : col.align === 'center'
                          ? 'text-center'
                          : 'text-left'
                      }`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {!loading && filteredRows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-dynamics-rail/50 border-t border-dynamics-border text-xs text-dynamics-textMuted">
          <span>
            Showing {startIdx + 1}–{Math.min(startIdx + pageSize, filteredRows.length)} of {filteredRows.length}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              <FontAwesomeIcon icon={faChevronLeft} /> Prev
            </button>
            <span className="px-2 font-medium text-dynamics-text">
              Page {safePage} of {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="dynamics-btn-secondary py-1 px-2 text-xs"
            >
              Next <FontAwesomeIcon icon={faChevronRight} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
