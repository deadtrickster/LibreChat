import { memo, useMemo, useRef } from 'react';
import { atom, useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { ImagePreview, getFileType } from '@librechat/chat/components';
import { FileIcon, Checkbox, TooltipAnchor, Chip } from '@librechat/client';
import type { ColumnDef } from '@tanstack/react-table';
import type { TFile } from 'librechat-data-provider';
import { formatFileSize, showTooltipOnOverflow, suppressUnclippedFocusTooltip } from '~/utils';
import { fileLabel, indexState } from './labels';
import { useLocalize } from '~/hooks';

const Filename = memo(function Filename({ file, detail }: { file: TFile; detail: string }) {
  const image = file.type?.startsWith('image/') ? file.preview || file.filepath : undefined;
  const failure = useMemo(() => atom<string | undefined>(undefined), []);
  const [failedImage, setFailedImage] = useAtom(failure);
  const index = file.filename.lastIndexOf('.');
  const extension = index > 0 && index < file.filename.length - 1 ? file.filename.slice(index) : '';
  const stem = extension ? file.filename.slice(0, index) : file.filename;
  return (
    <div className="flex min-w-0 items-center gap-2 sm:gap-3">
      {image && image !== failedImage ? (
        <span className="shrink-0" onErrorCapture={() => setFailedImage(image)}>
          <ImagePreview url={image} alt={file.filename} className="size-7 shrink-0 sm:size-9" />
        </span>
      ) : (
        <span className="shrink-0 max-sm:[&_svg]:size-7">
          <FileIcon fileType={getFileType(file.type || 'application/octet-stream')} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <TooltipAnchor
          description={file.filename}
          showOnHover={showTooltipOnOverflow}
          onFocusVisible={suppressUnclippedFocusTooltip}
          render={
            <span
              tabIndex={0}
              aria-label={file.filename}
              dir="auto"
              className="flex w-fit max-w-full items-baseline"
            >
              <span className="truncate [unicode-bidi:isolate]">{stem}</span>
              {extension && (
                <span className="max-w-[45%] shrink-0 truncate [unicode-bidi:isolate]">
                  {extension}
                </span>
              )}
            </span>
          }
        />
        {detail && <span className="text-text-secondary block truncate text-xs">{detail}</span>}
      </div>
    </div>
  );
});

export type RowToggleHandler = (
  rowIndex: number,
  fileId: string,
  nextChecked: boolean,
  shiftKey: boolean,
) => void;

export function useColumns(
  narrow: boolean,
  onToggleRow?: RowToggleHandler,
  onToggleAll?: (checked: boolean) => void,
  hasNextPage = false,
): ColumnDef<TFile>[] {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const shiftKeyRef = useRef(false);
  return useMemo(() => {
    const formatter = new Intl.DateTimeFormat(i18n.language, {
      day: 'numeric',
      month: narrow ? 'numeric' : 'short',
      year: narrow ? '2-digit' : 'numeric',
    });
    function updated(file: TFile) {
      const date = new Date(file.updatedAt ?? '');
      return Number.isNaN(date.getTime()) ? '' : formatter.format(date);
    }
    return [
      {
        id: 'select',
        size: narrow ? 32 : 44,
        enableSorting: false,
        header: ({ table }) => {
          const hasRows = table.getRowModel().rows.length > 0;
          return (
            <Checkbox
              aria-label={
                hasNextPage
                  ? localize('com_files_select_all_loaded')
                  : localize('com_ui_select_all')
              }
              disabled={!hasRows}
              checked={
                hasRows &&
                (table.getIsAllRowsSelected() || (table.getIsSomeRowsSelected() && 'indeterminate'))
              }
              onCheckedChange={(value) => {
                if (onToggleAll) {
                  onToggleAll(!!value);
                } else {
                  table.toggleAllRowsSelected(!!value);
                }
              }}
            />
          }
        />
      );
    },
    cell: ({ row }) => {
      const localize = useLocalize();
      return (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label={localize('com_ui_select_row')}
          className="flex"
        />
      );
    },
    enableSorting: false,
    enableHiding: false,
  },
  {
    meta: {
      size: '150px',
    },
    accessorKey: 'filename',
    header: ({ column }) => {
      const localize = useLocalize();
      const sortState = column.getIsSorted();
      let SortIcon = ArrowUpDown;
      let ariaSort: 'ascending' | 'descending' | 'none' = 'none';
      if (sortState === 'desc') {
        SortIcon = ArrowDown;
        ariaSort = 'descending';
      } else if (sortState === 'asc') {
        SortIcon = ArrowUp;
        ariaSort = 'ascending';
      }
      return (
        <TooltipAnchor
          description={localize('com_ui_name_sort')}
          side="top"
          render={
            <Button
              variant="ghost"
              className="touch:min-h-10 touch:min-w-10 px-2 py-0 text-xs max-md:px-1 sm:px-2 sm:py-2 sm:text-sm"
              onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
              aria-sort={ariaSort}
              aria-label={localize('com_ui_name_sort')}
              aria-hidden="true"
              aria-current={sortState ? 'true' : 'false'}
            >
              {localize('com_ui_name')}
              <SortIcon className="ms-1 h-3 w-4 sm:ms-2 sm:h-4 sm:w-4" />
            </Button>
          }
        />
      );
    },
    cell: ({ row }) => {
      const file = row.original;
      if (file.type?.startsWith('image')) {
        return (
          <div className="flex min-w-0 gap-2">
            <ImagePreview
              url={file.filepath}
              className="relative h-10 w-10 shrink-0 overflow-visible rounded-md"
              source={file.source}
            />
            <span className="min-w-0 self-center truncate">{file.filename}</span>
          </div>
        );
      }

      const fileType = getFileType(file.type);
      return (
        <div className="flex min-w-0 gap-2">
          {fileType && <FilePreview fileType={fileType} className="relative" file={file} />}
          <span className="min-w-0 self-center truncate">{file.filename}</span>
        </div>
      );
    },
  },
  {
    accessorKey: 'updatedAt',
    header: ({ column }) => {
      const localize = useLocalize();
      const sortState = column.getIsSorted();
      let SortIcon = ArrowUpDown;
      let ariaSort: 'ascending' | 'descending' | 'none' = 'none';
      if (sortState === 'desc') {
        SortIcon = ArrowDown;
        ariaSort = 'descending';
      } else if (sortState === 'asc') {
        SortIcon = ArrowUp;
        ariaSort = 'ascending';
      }
      return (
        <TooltipAnchor
          description={localize('com_ui_date_sort')}
          side="top"
          render={
            <Button
              variant="ghost"
              onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
              className="touch:min-h-10 touch:min-w-10 px-2 py-0 text-xs max-md:px-1 sm:px-2 sm:py-2 sm:text-sm"
              aria-sort={ariaSort}
              aria-label={localize('com_ui_date_sort')}
              aria-hidden="true"
              aria-current={sortState ? 'true' : 'false'}
            >
              {localize('com_ui_date')}
              <SortIcon className="ms-1 h-3 w-4 sm:ms-2 sm:h-4 sm:w-4" />
            </Button>
          }
        />
      );
    },
    cell: ({ row }) => {
      const isSmallScreen = useMediaQuery('(max-width: 768px)');
      return formatDate(row.original.updatedAt?.toString() ?? '', isSmallScreen);
    },
  },
  {
    accessorKey: 'filterSource',
    header: ({ column }) => {
      const localize = useLocalize();
      return (
        <SortFilterHeader
          column={column}
          title={localize('com_ui_storage')}
          ariaLabel={localize('com_ui_storage_filter_sort')}
          filters={{
            Storage: Object.values(FileSources).filter(
              (value) =>
                value === FileSources.local ||
                value === FileSources.openai ||
                value === FileSources.azure,
            ),
          }}
          valueMap={{
            [FileSources.azure]: 'com_ui_azure',
            [FileSources.openai]: 'com_ui_openai',
            [FileSources.local]: 'com_ui_host',
          }}
        />
      );
    },
    cell: ({ row }) => {
      const localize = useLocalize();
      const { source } = row.original;
      if (source === FileSources.openai) {
        return (
          <div className="flex flex-wrap items-center gap-2">
            <OpenAIMinimalIcon className="icon-sm" />
            {'OpenAI'}
          </div>
        );
      } else if (source === FileSources.azure) {
        return (
          <div className="flex flex-wrap items-center gap-2">
            <AzureMinimalIcon className="icon-sm" />
            {'Azure'}
          </div>
        );
      }
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Database className="icon-sm" aria-hidden="true" />
          {localize('com_ui_host')}
        </div>
      );
    },
  },
  {
    accessorKey: 'context',
    header: ({ column }) => {
      const localize = useLocalize();
      return (
        <SortFilterHeader
          column={column}
          title={localize('com_ui_context')}
          ariaLabel={localize('com_ui_context_filter_sort')}
          filters={{
            Context: Object.values(FileContext).filter(
              (value) => value === FileContext[value ?? ''],
            ),
          }}
          valueMap={contextMap}
        />
      );
    },
    cell: ({ row }) => {
      const { context } = row.original;
      const localize = useLocalize();
      return (
        <div className="flex flex-wrap items-center gap-2">
          {localize(contextMap[context ?? FileContext.unknown])}
        </div>
      );
    },
  },
  {
    accessorKey: 'bytes',
    header: ({ column }) => {
      const localize = useLocalize();
      const sortState = column.getIsSorted();
      let SortIcon = ArrowUpDown;
      let ariaSort: 'ascending' | 'descending' | 'none' = 'none';
      if (sortState === 'desc') {
        SortIcon = ArrowDown;
        ariaSort = 'descending';
      } else if (sortState === 'asc') {
        SortIcon = ArrowUp;
        ariaSort = 'ascending';
      }
      return (
        <TooltipAnchor
          description={localize('com_ui_size_sort')}
          side="top"
          render={
            <Button
              variant="ghost"
              className="touch:min-h-10 touch:min-w-10 px-2 py-0 text-xs max-md:px-1 sm:px-2 sm:py-2 sm:text-sm"
              onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
              aria-sort={ariaSort}
              aria-label={localize('com_ui_size_sort')}
              aria-hidden="true"
              aria-current={sortState ? 'true' : 'false'}
            >
              {localize('com_ui_size')}
              <SortIcon className="ms-1 h-3 w-4 sm:ms-2 sm:h-4 sm:w-4" />
            </Button>
          }
        />
      );
    },
    cell: ({ row }) => {
      const suffix = ' MB';
      const value = Number((Number(row.original.bytes) / 1024 / 1024).toFixed(2));
      if (value < 0.01) {
        return '< 0.01 MB';
      }

      return `${value}${suffix}`;
    },
  },
];
