import type { ReactNode } from 'react';
import { VStack } from '@astryxdesign/core/Layout';
import { Pagination } from '@astryxdesign/core/Pagination';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Text } from '@astryxdesign/core/Text';
import '../features/admin/AdminConsolePage.css';

/** Compact inline skeleton rendered inside a Table on first-ever fetch (never flashes EmptyState). */
export function TableLoadingSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <VStack gap={2} style={{ padding: '16px 20px' }}>
      {Array.from({ length: rows }, (_, idx) => (
        <Skeleton key={idx} height={28} />
      ))}
    </VStack>
  );
}

export interface DataTablePaginationConfig {
  page: number;
  pageSize: number;
  totalItems: number;
  pageSizeOptions?: number[];
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

export interface DataTableFrameProps {
  /** Optional compact KPI / status strip rendered above the filter toolbar. */
  statusStrip?: ReactNode;
  /** Optional filter & action toolbar rendered above the scrollable table frame. */
  toolbar?: ReactNode;
  /** Scrollable `<Table>` content; `thead th` stays sticky automatically. */
  children: ReactNode;
  /** Left-side summary text in the pinned bottom footer bar. */
  footerSummary?: ReactNode;
  /** Right-side custom footer content (used when `pagination` is omitted). */
  footerEnd?: ReactNode;
  /** Pinned bottom pagination bar (mutually exclusive with `footerEnd`). */
  pagination?: DataTablePaginationConfig;
  /** Optional dialogs/modals rendered alongside the frame. */
  overlays?: ReactNode;
}

/**
 * Shared single-viewport (100dvh) flex table frame:
 * - Fixed optional status strip + filter toolbar at top
 * - Scrollable table region in the middle (`flex: 1; min-height: 0; overflow: auto`)
 * - Pinned bottom footer / pagination bar always visible without outer page scroll
 */
export function DataTableFrame({
  statusStrip,
  toolbar,
  children,
  footerSummary,
  footerEnd,
  pagination,
  overlays,
}: DataTableFrameProps) {
  return (
    <div className="inkwash-admin-pane">
      {statusStrip && <div className="inkwash-admin-status-strip">{statusStrip}</div>}
      {toolbar && <div className="inkwash-admin-toolbar">{toolbar}</div>}

      <div className="inkwash-admin-table-frame">
        <div className="inkwash-admin-table-scroll">{children}</div>
        {(footerSummary !== undefined || pagination !== undefined || footerEnd !== undefined) && (
          <div className="inkwash-admin-pagination-bar">
            <div>
              {typeof footerSummary === 'string' ? (
                <Text type="supporting" color="secondary">
                  {footerSummary}
                </Text>
              ) : (
                footerSummary
              )}
            </div>
            {pagination ? (
              <Pagination
                size="sm"
                variant="pages"
                page={pagination.page}
                totalItems={pagination.totalItems}
                pageSize={pagination.pageSize}
                pageSizeOptions={pagination.pageSizeOptions ?? [20, 30, 50, 100]}
                onChange={pagination.onPageChange}
                onPageSizeChange={(size) => {
                  pagination.onPageSizeChange(size);
                  pagination.onPageChange(1);
                }}
              />
            ) : (
              footerEnd
            )}
          </div>
        )}
      </div>

      {overlays}
    </div>
  );
}
