import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { useSetAtom } from 'jotai';
import { filesFamily } from '@librechat/chat/react';
import { FileContext } from 'librechat-data-provider';
import { useVirtualizer } from '@tanstack/react-virtual';
import { flexRender, useReactTable, getCoreRowModel } from '@tanstack/react-table';
import {
  Alert,
  Table,
  Button,
  Spinner,
  TableRow,
  TableBody,
  TableCell,
  TableHead,
  TrashIcon,
  FilterInput,
  EmptyState,
  TableHeader,
  useMediaQuery,
} from '@librechat/client';
import type {
  FileListFacets,
  FileListSortBy,
  FileListSortOrder,
  TFile,
} from 'librechat-data-provider';
import type { RowSelectionState, SortingState, Updater } from '@tanstack/react-table';
import type { OnTrashed } from '~/hooks/Files/useDeleteFilesFromTable';
import type { CaptureAttachments } from '~/hooks/Files/useDraftUndo';
import type { RowToggleHandler } from './Columns';
import { useDeleteFilesFromTable } from '~/hooks/Files';
import { useColumns } from './Columns';
import { Controls } from './Controls';
import { useLocalize } from '~/hooks';
import Loading from '../Loading';
import Confirm from './Confirm';
import Actions from './Actions';
import { cn } from '~/utils';

const sortLabels = { asc: 'ascending', desc: 'descending', none: undefined } as const;
const ESTIMATED_ROW_HEIGHT = 60;
const KEYBOARD_PAGE_STEP = 10;
const EMPTY_FILES: TFile[] = [];
const getFileRowId = (file: TFile) => file.file_id;
const DEFAULT_COLUMN = {
  minSize: 0,
  size: Number.MAX_SAFE_INTEGER,
  maxSize: Number.MAX_SAFE_INTEGER,
};

function columnWidth(id: string, size: number, narrow: boolean) {
  if (id === 'actions') {
    return narrow
      ? 'calc(var(--theme-button-height-xs, 1.75rem) + 1rem)'
      : 'calc(var(--theme-icon-button-size-sm, 2rem) + 2rem)';
  }
  if (id === 'select' && narrow) {
    return 'calc(var(--theme-checkbox-size, 1rem) + 1rem)';
  }
  return size === Number.MAX_SAFE_INTEGER ? 'auto' : size;
}

function focusRowControl(container: HTMLElement | null, rowIndex: number, col?: string): boolean {
  if (!container) return false;
  const row = container.querySelector<HTMLElement>(`tbody tr[data-index="${rowIndex}"]`);
  if (!row) return false;
  const preferred = col
    ? row.querySelector<HTMLElement>(
        `td[data-col="${col}"] button, td[data-col="${col}"] [tabindex="0"]`,
      )
    : null;
  const fallback = row.querySelector<HTMLElement>(
    'button[role="checkbox"], button, [tabindex="0"]',
  );
  const target = preferred ?? fallback;
  if (!target) return false;
  target.focus({ preventScroll: true });
  return true;
}

/** Explicit header widths keep the phone table inside its dialog without horizontal cut. */
const PHONE_COLUMN_WIDTHS: Record<string, number> = {
  select: 40,
  updatedAt: 68,
  filterSource: 104,
  context: 120,
  bytes: 88,
};

const contextMap: Record<string, TranslationKeys> = {
  [FileContext.filename]: 'com_ui_name',
  [FileContext.updatedAt]: 'com_ui_date',
  [FileContext.filterSource]: 'com_ui_storage',
  [FileContext.context]: 'com_ui_context',
  [FileContext.bytes]: 'com_ui_size',
};

type Style = {
  width?: number | string;
  maxWidth?: number | string;
  minWidth?: number | string;
  zIndex?: number;
};

export default function DataTable<TData, TValue>({ columns, data }: DataTableProps<TData, TValue>) {
  const localize = useLocalize();
  const sorting = useMemo<SortingState>(
    () => [{ id: sortBy, desc: sortOrder === 'desc' }],
    [sortBy, sortOrder],
  );
  /* A wider cut than the other columns: below 1024px a fifth column truncates most names. */
  const showIndex = useMediaQuery('(min-width: 1024px)');
  const columnVisibility = useMemo(
    () => ({
      source: false,
      context: false,
      updatedAt: !isSmallScreen,
      bytes: !isSmallScreen,
      embedded: showIndex,
    }),
    [isSmallScreen, showIndex],
  );

  const [rowSelection, setRowSelection] = useState({});
  const [sorting, setSorting] = useState<SortingState>([]);
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const isPhone = useMediaQuery('(max-width: 767px)');
  const isNarrowPhone = useMediaQuery('(max-width: 359px)');
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  /** The phone keeps the columns a thumb needs: Name, Storage and (when it fits) Date. */
  const defaultHiddenColumns = useMemo<VisibilityState>(() => {
    if (!isPhone) {
      return {};
    }
    const hidden: VisibilityState = { context: false, bytes: false };
    if (isNarrowPhone) {
      hidden.updatedAt = false;
    }
    return hidden;
  }, [isPhone, isNarrowPhone]);
  const effectiveColumnVisibility = useMemo(
    () => ({ ...defaultHiddenColumns, ...columnVisibility }),
    [defaultHiddenColumns, columnVisibility],
  );
  const scrollRef = useRef<HTMLDivElement>(null);

  const table = useReactTable({
    getRowId: getFileRowId,
    data,
    columns,
    manualSorting: true,
    manualFiltering: true,
    autoResetPageIndex: false,
    defaultColumn: DEFAULT_COLUMN,
    getCoreRowModel: getCoreRowModel(),
    onRowSelectionChange,
    state: {
      sorting,
      columnFilters,
      columnVisibility: effectiveColumnVisibility,
      rowSelection,
    },
  });

  const { rows } = table.getRowModel();
  rowsRef.current = rows;

  const estimateSize = useCallback(() => ESTIMATED_ROW_HEIGHT, []);
  const getItemKey = useCallback((index: number) => rows[index]?.id ?? index, [rows]);
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef]);
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    overscan: 8,
    initialRect: { width: 640, height: 480 },
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const lastVirtualIndex = virtualRows[virtualRows.length - 1]?.index ?? -1;

  useEffect(() => {
    if (
      hasNextPage &&
      !isFetching &&
      !isError &&
      rows.length > 0 &&
      lastVirtualIndex >= rows.length - 8
    ) {
      onFetchNextPage();
    }
  }, [hasNextPage, isFetching, isError, rows.length, lastVirtualIndex, onFetchNextPage]);

  // Complete deferred focus once a virtualized row scrolled into view via keyboard mounts.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (rows.length === 0 || pending.index >= rows.length) {
      pendingFocusRef.current = null;
      return;
    }
    if (focusRowControl(scrollRef.current, pending.index, pending.col)) {
      pendingFocusRef.current = null;
    }
  }, [virtualRows, rows.length, pendingFocusRef, scrollRef]);

  const handleBodyKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
      if (event.defaultPrevented || rows.length === 0) return;
      const target = event.target as HTMLElement | null;
      if (!target || target.closest('[role="menu"], [aria-haspopup]') != null) return;
      const rowElement = target.closest<HTMLElement>('tr[data-index]');
      if (!rowElement) return;
      const currentIndex = Number(rowElement.getAttribute('data-index'));
      if (!Number.isInteger(currentIndex)) return;

      let nextIndex: number | null = null;
      if (event.key === 'ArrowDown') {
        nextIndex = Math.min(rows.length - 1, currentIndex + 1);
      } else if (event.key === 'ArrowUp') {
        nextIndex = Math.max(0, currentIndex - 1);
      } else if (event.key === 'PageDown') {
        nextIndex = Math.min(rows.length - 1, currentIndex + KEYBOARD_PAGE_STEP);
      } else if (event.key === 'PageUp') {
        nextIndex = Math.max(0, currentIndex - KEYBOARD_PAGE_STEP);
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = rows.length - 1;
      }

      if (nextIndex == null || nextIndex === currentIndex) return;
      event.preventDefault();

      const col =
        target.closest<HTMLElement>('td[data-col]')?.getAttribute('data-col') ?? undefined;
      pendingFocusRef.current = { index: nextIndex, col };
      rowVirtualizer.scrollToIndex(nextIndex, { align: 'auto' });
      if (focusRowControl(scrollRef.current, nextIndex, col)) {
        pendingFocusRef.current = null;
      }
      if (hasNextPage && !isFetching && !isError && nextIndex >= rows.length - 8) {
        onFetchNextPage();
      }
    },
    [
      rows.length,
      rowVirtualizer,
      hasNextPage,
      isFetching,
      isError,
      onFetchNextPage,
      pendingFocusRef,
      scrollRef,
    ],
  );

  const paddingTop = virtualRows[0]?.start ?? 0;
  const paddingBottom =
    virtualRows.length > 0
      ? rowVirtualizer.getTotalSize() - (virtualRows[virtualRows.length - 1]?.end ?? 0)
      : 0;
  const visibleColumnCount = table.getVisibleLeafColumns().length;
  const widthFor = (columnId: string, size: number) => {
    if (isPhone) {
      return PHONE_COLUMN_WIDTHS[columnId] ?? (size === Number.MAX_SAFE_INTEGER ? 'auto' : size);
    }
    return size === Number.MAX_SAFE_INTEGER ? 'auto' : size;
  };

  let ariaRowCount: number | undefined;
  if (rows.length > 0) {
    if (total != null) {
      ariaRowCount = Math.max(total, rows.length) + 1;
    } else if (hasNextPage) {
      ariaRowCount = -1;
    } else {
      ariaRowCount = rows.length + 1;
    }
  }

  const headerRef = useRef<HTMLTableSectionElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const showTableContent = !(isLoading && rows.length === 0) && !(isError && rows.length === 0);

  useLayoutEffect(() => {
    const node = showTableContent ? headerRef.current : null;
    if (!node) {
      setHeaderHeight(0);
      return;
    }
    const update = () => {
      const next = node.getBoundingClientRect().height;
      setHeaderHeight((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [showTableContent]);

  if (isError && rows.length === 0) {
    return (
      <Alert variant="error">
        {localize('com_files_load_error')}{' '}
        <Button variant="outline" onClick={onRetry}>
          {localize('com_ui_retry')}
        </Button>
      </Alert>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-md">
      {showTableContent && headerHeight > 0 && (
        <div
          aria-hidden="true"
          data-testid="files-table-header-backdrop"
          className="bg-surface-secondary border-border-light pointer-events-none absolute inset-x-px top-px border-b-(length:--theme-table-row-stroke)"
          style={{ height: headerHeight }}
        />
      )}
      <div
        ref={scrollRef}
        className="[container-type:inline-size] relative grid h-full max-h-[calc(100vh-20rem)] min-h-[calc(100vh-20rem)] w-full flex-1 overflow-hidden overflow-x-auto overflow-y-auto rounded-md"
      >
        {/* Unwrapped: this div is the scroller the virtualizer observes, so the table
            must not add its own scrolling wrapper inside it. */}
        <Table
          unwrapped
          aria-rowcount={rows.length > 0 ? rows.length + 1 : undefined}
          className="w-full min-w-[18.75rem] border-separate border-spacing-0 self-start max-md:min-w-0 max-md:table-fixed"
        >
          <TableHeader sticky>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} aria-rowindex={1}>
                {headerGroup.headers.map((header) => {
                  if (!header.column.getIsVisible()) {
                    return null;
                  }
                  const size = header.getSize();
                  const style: Style = {
                    width: widthFor(header.column.id, size),
                  };

                  return (
                    <TableHead
                      key={header.id}
                      size="sm"
                      className={cn(
                        'px-2 whitespace-nowrap sm:px-4',
                        header.column.id === 'select' ? 'max-md:px-0' : 'max-md:px-1',
                      )}
                      style={{ ...style }}
                    >
                      <EmptyState
                        icon={Folder}
                        title={
                          hasActiveFilters
                            ? localize('com_files_no_results')
                            : localize('com_files_empty_library')
                        }
                      />
                    </TableCell>
                  </TableRow>
                )}
                {virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) {
                    return null;
                  }
                  return (
                    <TableRow
                      key={virtualRow.key}
                      ref={rowVirtualizer.measureElement}
                      data-index={virtualRow.index}
                      aria-rowindex={virtualRow.index + 2}
                      data-state={row.getIsSelected() && 'selected'}
                    >
                      {row.getVisibleCells().map((cell) => {
                        const size = cell.column.getSize();
                        const style: Style = {
                          width: widthFor(cell.column.id, size),
                        };

                        return (
                          <TableCell
                            key={cell.id}
                            size="compact"
                            className={cn(
                              'px-2 text-xs sm:px-4 sm:text-sm [tr[data-disabled=true]_&]:opacity-50',
                              cell.column.id === 'select'
                                ? 'overflow-visible max-md:px-0'
                                : 'overflow-x-auto max-md:px-1',
                            )}
                            style={style}
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
                {paddingBottom > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={visibleColumnCount} style={{ height: paddingBottom }} />
                  </tr>
                )}
              </>
            ) : (
              <TableRow>
                <TableCell colSpan={visibleColumnCount} className="h-24">
                  {/* The table can be wider than the scroller; the message stays in view. */}
                  <div className="sticky start-0 -mx-4 w-[100cqw] text-center">
                    {localize('com_files_no_results')}
                  </div>
                </TableCell>
              </TableRow>
            )}
            {(hasNextPage || (isError && rows.length > 0)) && (
              <div className="flex justify-center py-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isFetching}
                  onClick={isError ? onRetry : onFetchNextPage}
                >
                  {isFetchingNextPage && <Spinner className="me-2 size-3.5" />}
                  {localize(isError ? 'com_ui_retry' : 'com_ui_load_more')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

export default function DataTable({
  data,
  total,
  facets,
  search,
  activeSearch,
  onSearchChange,
  source,
  context,
  onSourceChange,
  onContextChange,
  sortBy,
  sortOrder,
  onSortChange,
  hasNextPage,
  isLoading,
  isFetching,
  isFetchingNextPage,
  isError,
  onFetchNextPage,
  onRetry,
  pagesLoaded,
  onTrashed,
  capture,
}: {
  data: TFile[];
  total?: number;
  facets?: FileListFacets;
  search: string;
  activeSearch?: string;
  onSearchChange: (value: string) => void;
  source?: string;
  context?: string;
  onSourceChange: (value?: string) => void;
  onContextChange: (value?: string) => void;
  sortBy: FileListSortBy;
  sortOrder: FileListSortOrder;
  onSortChange: (sortBy: FileListSortBy, sortOrder: FileListSortOrder) => void;
  hasNextPage: boolean;
  isLoading: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isError: boolean;
  onFetchNextPage: () => void;
  onRetry: () => void;
  pagesLoaded: number;
  onTrashed?: OnTrashed;
  capture?: CaptureAttachments;
}) {
  const localize = useLocalize();
  const [isDeleting, setIsDeleting] = useState(false);
  const [snapshot, setSnapshot] = useState<TFile[]>([]);
  const bulkTrigger = useRef<HTMLButtonElement>(null);
  const [hasFailure, setHasFailure] = useState(false);
  const { deleteFiles } = useDeleteFilesFromTable(onTrashed, capture);
  const deleteFilesRef = useRef(deleteFiles);
  deleteFilesRef.current = deleteFiles;

  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const anchorRowIdRef = useRef<string | null>(null);
  const pendingFocusRef = useRef<{ index: number; col?: string } | null>(null);
  const rowsRef = useRef<Array<{ id: string }>>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const remove = useCallback(async (files: TFile[]) => {
    setIsDeleting(true);
    setHasFailure(false);
    try {
      const failed = await deleteFilesRef.current(files);
      setHasFailure(failed.size > 0);
      setRowSelection((current) => {
        const next = { ...current };
        for (const file of files) {
          if (failed.has(file.file_id)) {
            next[file.file_id] = true;
          } else {
            delete next[file.file_id];
          }
        }
        return next;
      });
    } finally {
      setIsDeleting(false);
    }
  }, []);

  const isSmallScreen = useMediaQuery('(max-width: 639px)');

  const handleToggleRow = useCallback(
    (rowIndex: number, fileId: string, nextChecked: boolean, shiftKey: boolean) => {
      const currentRows = rowsRef.current;
      if (shiftKey && anchorRowIdRef.current != null) {
        const anchorIndex = currentRows.findIndex((row) => row.id === anchorRowIdRef.current);
        if (anchorIndex >= 0) {
          const start = Math.min(anchorIndex, rowIndex);
          const end = Math.max(anchorIndex, rowIndex);
          setRowSelection((prev) => {
            const next = { ...prev };
            for (let i = start; i <= end; i++) {
              const id = currentRows[i]?.id;
              if (!id) continue;
              if (nextChecked) {
                next[id] = true;
              } else {
                delete next[id];
              }
            }
            return next;
          });
          anchorRowIdRef.current = fileId;
          return;
        }
      }
      setRowSelection((prev) => {
        const next = { ...prev };
        if (nextChecked) {
          next[fileId] = true;
        } else {
          delete next[fileId];
        }
        return next;
      });
      anchorRowIdRef.current = fileId;
    },
    [],
  );

  const handleToggleAll = useCallback((checked: boolean) => {
    anchorRowIdRef.current = null;
    if (!checked) {
      setRowSelection((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    const next: RowSelectionState = {};
    for (const row of rowsRef.current) {
      next[row.id] = true;
    }
    setRowSelection(next);
  }, []);

  // Changing search, filters, or sort resets scroll position and clears selection so
  // hidden items from a previous query cannot be deleted accidentally.
  useEffect(() => {
    setRowSelection((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    anchorRowIdRef.current = null;
    pendingFocusRef.current = null;
    if (scrollRef.current && scrollRef.current.scrollTop !== 0) {
      scrollRef.current.scrollTop = 0;
    }
  }, [search, activeSearch, source, context, sortBy, sortOrder]);

  const handleClearToolbarFilters = useCallback(() => {
    onSourceChange(undefined);
    onContextChange(undefined);
  }, [onSourceChange, onContextChange]);

  const selectedFiles = useMemo(() => {
    if (Object.keys(rowSelection).length === 0) {
      return EMPTY_FILES;
    }
    return data.filter((file) => Boolean(rowSelection[file.file_id]));
  }, [data, rowSelection]);

  const selected = selectedFiles.length;
  const bulk = selected > 0 || snapshot.length > 0 || isDeleting;
  const hasActiveFilters = Boolean(search || source || context);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center gap-2">
        <FilterInput
          inputId="files-filter"
          label={localize('com_files_filter')}
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          surface="dialog"
          containerClassName="min-w-0 flex-1"
        />
        <div className="relative grid min-w-0">
          <div
            aria-hidden={bulk}
            inert={bulk ? '' : undefined}
            className={cn(
              'duration-theme-fast col-start-1 row-start-1 flex flex-wrap items-center justify-end gap-2 transition-opacity ease-out motion-reduce:transition-none',
              bulk && 'absolute inset-e-0 opacity-0',
            )}
          >
            <Controls
              data={data}
              facets={facets}
              source={source}
              context={context}
              onSourceChange={onSourceChange}
              onContextChange={onContextChange}
              onClearFilters={handleClearToolbarFilters}
              sortBy={sortBy}
              sortOrder={sortOrder}
              onSortChange={onSortChange}
            />
          </div>
          <div
            aria-hidden={!bulk}
            inert={!bulk ? '' : undefined}
            className={cn(
              'duration-theme-fast col-start-1 row-start-1 flex flex-wrap items-center justify-end gap-2 transition-opacity ease-out motion-reduce:transition-none',
              !bulk && 'absolute inset-e-0 opacity-0',
            )}
          >
            <span className="text-text-secondary text-sm" role="status">
              {localize('com_ui_selected_count', { count: selected })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setRowSelection((prev) => (Object.keys(prev).length === 0 ? prev : {}));
                anchorRowIdRef.current = null;
                document.getElementById('files-filter')?.focus({ preventScroll: true });
              }}
            >
              {localize('com_ui_clear')}
            </Button>
            <Button
              ref={bulkTrigger}
              variant="outline"
              size="sm"
              aria-label={localize('com_ui_delete')}
              aria-haspopup="dialog"
              disabled={!selected || isDeleting}
              onClick={() => setSnapshot(selectedFiles)}
            >
              {isDeleting ? (
                <Spinner className="size-3.5 sm:size-4" />
              ) : (
                <TrashIcon className="size-3.5 sm:size-4" />
              )}
              {!isSmallScreen && <span className="ms-2">{localize('com_ui_delete')}</span>}
            </Button>
            {snapshot.length > 0 && (
              <Confirm
                files={snapshot}
                triggerRef={bulkTrigger}
                onClose={() => setSnapshot([])}
                onConfirm={() => void remove(snapshot)}
              />
            )}
          </div>
        </div>
      </div>
      {hasFailure && <Alert variant="error">{localize('com_ui_delete_partial_failure')}</Alert>}
      <FilesGrid
        data={data}
        total={total}
        hasActiveFilters={hasActiveFilters}
        sortBy={sortBy}
        sortOrder={sortOrder}
        hasNextPage={hasNextPage}
        isLoading={isLoading}
        isFetching={isFetching}
        isFetchingNextPage={isFetchingNextPage}
        isError={isError}
        onFetchNextPage={onFetchNextPage}
        onRetry={onRetry}
        pagesLoaded={pagesLoaded}
        isSmallScreen={isSmallScreen}
        rowSelection={rowSelection}
        onRowSelectionChange={setRowSelection}
        onToggleRow={handleToggleRow}
        onToggleAll={handleToggleAll}
        onDelete={remove}
        isDeleting={isDeleting}
        scrollRef={scrollRef}
        pendingFocusRef={pendingFocusRef}
        rowsRef={rowsRef}
      />
    </div>
  );
}
