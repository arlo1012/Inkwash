import { useState, type ReactNode } from 'react';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Table, type TableColumn } from '@astryxdesign/core/Table';
import { useToast } from '@astryxdesign/core/Toast';
import { DataTableFrame, TableLoadingSkeleton } from './DataTableFrame';
import { useSwrData } from '../shared/swrCache';

export interface PagedTableResult<T> {
  items: T[];
  total: number;
}

export function usePagedTable<T, TRes extends PagedTableResult<T> = PagedTableResult<T>>(params: {
  cacheKeyPrefix: string;
  filterKey: string;
  defaultPageSize?: number;
  deps?: readonly unknown[];
  errorMessage: string;
  errorToastId: string;
  fetcher: (args: { limit: number; offset: number; signal: AbortSignal }) => Promise<TRes>;
}) {
  const showToast = useToast();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(params.defaultPageSize ?? 30);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const cacheKey = `${params.cacheKeyPrefix}:${params.filterKey}:${page}:${pageSize}`;
  const { data, isInitialLoading, reload } = useSwrData<TRes>(
    cacheKey,
    (signal) =>
      params.fetcher({
        limit: pageSize,
        offset: (Math.max(1, page) - 1) * pageSize,
        signal,
      }),
    [...(params.deps ?? [])],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : params.errorMessage,
          uniqueID: params.errorToastId,
        });
      },
    },
  );

  const refresh = async () => {
    setIsRefreshing(true);
    try {
      await reload();
    } finally {
      setIsRefreshing(false);
    }
  };

  return {
    rawData: data,
    items: data?.items ?? [],
    total: data?.total ?? 0,
    page,
    pageSize,
    setPage,
    setPageSize,
    isInitialLoading,
    isRefreshing,
    reload,
    refresh,
  };
}

export function useToastAction() {
  const showToast = useToast();
  return async <T,>(
    fn: () => Promise<T>,
    opts: { ok?: string | ((res: T) => string); err: string; id: string; setBusy?: (v: boolean) => void },
  ): Promise<T | undefined> => {
    opts.setBusy?.(true);
    try {
      const res = await fn();
      const msg = typeof opts.ok === 'function' ? opts.ok(res) : opts.ok;
      if (msg) showToast({ body: msg, uniqueID: `${opts.id}-ok` });
      return res;
    } catch (e) {
      showToast({ body: e instanceof Error ? e.message : opts.err, uniqueID: `${opts.id}-err` });
      return undefined;
    } finally {
      opts.setBusy?.(false);
    }
  };
}

export interface PagedTableViewProps<T extends Record<string, unknown>> {
  items: T[];
  total: number;
  columns: TableColumn<T>[];
  idKey: keyof T & string;
  page: number;
  pageSize: number;
  pageSizeOptions?: number[];
  onPageChange: (p: number) => void;
  onPageSizeChange: (s: number) => void;
  isInitialLoading: boolean;
  statusStrip?: ReactNode;
  toolbar?: ReactNode;
  footerSummary: string;
  overlays?: ReactNode;
  emptyTitle: string;
  emptyDescription: string;
  emptyActions?: ReactNode;
}

export function PagedTableView<T extends Record<string, unknown>>(props: PagedTableViewProps<T>) {
  return (
    <DataTableFrame
      statusStrip={props.statusStrip}
      toolbar={props.toolbar}
      footerSummary={props.footerSummary}
      pagination={{
        page: props.page,
        pageSize: props.pageSize,
        totalItems: props.total,
        pageSizeOptions: props.pageSizeOptions ?? [20, 30, 50, 100],
        onPageChange: props.onPageChange,
        onPageSizeChange: props.onPageSizeChange,
      }}
      overlays={props.overlays}
    >
      <Table
        data={props.items}
        columns={props.columns}
        idKey={props.idKey}
        density="compact"
        dividers="rows"
        hasHover
        emptyState={
          props.isInitialLoading ? (
            <TableLoadingSkeleton />
          ) : (
            <EmptyState
              title={props.emptyTitle}
              description={props.emptyDescription}
              actions={props.emptyActions}
              isCompact
            />
          )
        }
      />
    </DataTableFrame>
  );
}
