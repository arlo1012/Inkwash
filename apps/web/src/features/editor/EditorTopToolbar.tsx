import type { ReactNode } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUpTrayIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  PencilSquareIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { Text } from '@astryxdesign/core/Text';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { INKWASH_TARGET_LEVELS, type InkwashPolicyConfig, type RevisionNode } from '@inkwash/core';
import type { WorkspaceSection } from '../../app/shell-side-nav/WorkspaceSideNav';
import { ReaderSettingsPanel } from '../reader/ReaderSettingsPanel';
import type { ReaderSettings } from '../reader/readerSettings';
import { WorkspaceViewSwitcher } from '../workspace/components/WorkspaceViewSwitcher';
import { PolicyQuickPanel } from './PolicyQuickPanel';

const ZHUQUE_DETECT_URL = 'https://matrix.tencent.com/ai-detect/';

export interface EditorTopToolbarProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  docTitle: string;
  versionTag: string;
  paragraphCount: number;
  revision: RevisionNode;
  isFolderProject: boolean;
  isEmptyDoc: boolean;
  isFullDocEdit: boolean;
  isBusy: boolean;
  hasScan: boolean;
  isBodyCopied: boolean;
  hasCopyableBody: boolean;
  isInspectorOpen: boolean;
  policy: InkwashPolicyConfig;
  settings: ReaderSettings;
  canFormatNow: boolean;
  diskSyncControl?: ReactNode;
  onOpenTreeDrawer: () => void;
  onScanNow: () => void;
  onToggleFullDocEdit: () => void;
  onCopyFullText: () => void;
  onChangePolicy: (next: InkwashPolicyConfig) => void;
  onOpenPolicySettings: () => void;
  onUpdateReaderSettings: (patch: Partial<ReaderSettings>) => void;
  onResetReaderSettings: () => void;
  onFormatNow: () => void;
  onRewriteViaEngine?: () => void;
  onRequestImportFile: () => void;
  onExportMd: () => void;
  onToggleInspector: () => void;
}

export function EditorTopToolbar({
  activeSection,
  onSelectSection,
  docTitle,
  versionTag,
  paragraphCount,
  revision,
  isFolderProject,
  isEmptyDoc,
  isFullDocEdit,
  isBusy,
  hasScan,
  isBodyCopied,
  hasCopyableBody,
  isInspectorOpen,
  policy,
  settings,
  canFormatNow,
  diskSyncControl,
  onOpenTreeDrawer,
  onScanNow,
  onToggleFullDocEdit,
  onCopyFullText,
  onChangePolicy,
  onOpenPolicySettings,
  onUpdateReaderSettings,
  onResetReaderSettings,
  onFormatNow,
  onRewriteViaEngine,
  onRequestImportFile,
  onExportMd,
  onToggleInspector,
}: EditorTopToolbarProps) {
  return (
    <Toolbar
      label="正文标题栏"
      className="inkwash-pane-topbar"
      startContent={
        <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
          {isFolderProject && (
            <span className="inkwash-tree-mobile-trigger">
              <button
                type="button"
                className="inkwash-act"
                data-icon-only="true"
                aria-label="目录"
                title="打开目录"
                onClick={onOpenTreeDrawer}
              >
                <FolderOpenIcon aria-hidden />
              </button>
            </span>
          )}
          <Text type="body" weight="semibold" maxLines={1} style={{ minWidth: 0 }}>
            {docTitle}
          </Text>
          <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
          <WorkspaceViewSwitcher activeSection={activeSection} onSelectSection={onSelectSection} />
          {paragraphCount > 0 && (
            <span
              className="inkwash-meta-text inkwash-topbar-meta"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {versionTag} · {paragraphCount} 段 · {revision.charCount} 字
            </span>
          )}
        </HStack>
      }
      endContent={
        <div className="inkwash-topbar-actions">
          {diskSyncControl}
          {diskSyncControl && !isEmptyDoc && (
            <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
          )}
          {!isEmptyDoc && (
            <>
              <button
                type="button"
                className="inkwash-act"
                data-tone="primary"
                disabled={isFullDocEdit || paragraphCount === 0 || isBusy}
                aria-busy={isBusy || undefined}
                onClick={onScanNow}
              >
                {isBusy ? (
                  <span className="inkwash-act-spin" aria-hidden />
                ) : (
                  <SparklesIcon aria-hidden />
                )}
                <span>{hasScan ? '重新检测' : '开始检测'}</span>
              </button>
              <button
                type="button"
                className="inkwash-act"
                disabled={isBusy && !isFullDocEdit}
                onClick={onToggleFullDocEdit}
              >
                {isFullDocEdit ? (
                  <DocumentTextIcon aria-hidden />
                ) : (
                  <PencilSquareIcon aria-hidden />
                )}
                <span>{isFullDocEdit ? '阅读审阅' : '全文编辑'}</span>
              </button>
              <button
                type="button"
                className="inkwash-act"
                data-active={isBodyCopied ? 'true' : undefined}
                disabled={!hasCopyableBody}
                title="复制当前正文内容到剪贴板"
                onClick={onCopyFullText}
              >
                {isBodyCopied ? <CheckIcon aria-hidden /> : <ClipboardDocumentIcon aria-hidden />}
                <span>{isBodyCopied ? '已复制' : '复制正文'}</span>
              </button>
            </>
          )}
          <a
            className="inkwash-act"
            href={ZHUQUE_DETECT_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="前往腾讯朱雀 AI 文本检测（新标签页）"
          >
            <ArrowTopRightOnSquareIcon aria-hidden />
            <span>朱雀检测</span>
          </a>
          <Popover
            label="策略速调"
            placement="below"
            alignment="end"
            content={
              <PolicyQuickPanel
                policy={policy}
                onChange={onChangePolicy}
                onOpenFullSettings={onOpenPolicySettings}
              />
            }
          >
            {(triggerProps) => (
              <button
                type="button"
                {...triggerProps}
                className="inkwash-act"
                title="快速调整处理模式、严格档位与异味阈值"
              >
                <AdjustmentsHorizontalIcon aria-hidden />
                <span>策略·{INKWASH_TARGET_LEVELS[policy.targetLevel].shortLabel}</span>
              </button>
            )}
          </Popover>
          <Popover
            label="阅读设置"
            placement="below"
            alignment="end"
            content={
              <ReaderSettingsPanel
                settings={settings}
                onChange={onUpdateReaderSettings}
                onReset={onResetReaderSettings}
                canFormatNow={canFormatNow}
                isFormatDisabled={isBusy}
                onFormatNow={onFormatNow}
              />
            }
          >
            {(triggerProps) => (
              <button
                type="button"
                {...triggerProps}
                className="inkwash-act"
                title="阅读设置：字体、字号、行距、版心、背景、格式化文本"
              >
                Aa
              </button>
            )}
          </Popover>
          {!isEmptyDoc && (
            <DropdownMenu
              alignment="end"
              hasChevron={false}
              renderTrigger={(triggerProps) => (
                <button
                  type="button"
                  {...triggerProps}
                  className="inkwash-act"
                  data-icon-only="true"
                  aria-label="更多操作"
                  title="更多操作"
                >
                  <EllipsisHorizontalIcon aria-hidden />
                </button>
              )}
              items={[
                ...(onRewriteViaEngine
                  ? [
                      {
                        label: '整章引擎精修',
                        icon: <Icon icon={WrenchScrewdriverIcon} size="sm" />,
                        isDisabled:
                          isBusy ||
                          isFullDocEdit ||
                          paragraphCount === 0 ||
                          policy.inkwashMode === 'llm-only',
                        onClick: onRewriteViaEngine,
                      },
                      { type: 'divider' as const },
                    ]
                  : []),
                {
                  label: '复制正文',
                  icon: <Icon icon={ClipboardDocumentIcon} size="sm" />,
                  isDisabled: !hasCopyableBody,
                  onClick: onCopyFullText,
                },
                {
                  label: '导入本地文件（覆盖为新版本）',
                  icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
                  isDisabled: isBusy,
                  onClick: onRequestImportFile,
                },
                {
                  label: '导出 Markdown',
                  icon: <Icon icon={ArrowDownTrayIcon} size="sm" />,
                  isDisabled: paragraphCount === 0,
                  onClick: onExportMd,
                },
                { type: 'divider' },
                {
                  label: '策略设置…',
                  icon: <Icon icon={AdjustmentsHorizontalIcon} size="sm" />,
                  onClick: onOpenPolicySettings,
                },
              ]}
            />
          )}
          <span className="inkwash-desktop-only">
            {!isInspectorOpen && (
              <button
                type="button"
                className="inkwash-act"
                title="打开助手"
                onClick={onToggleInspector}
              >
                <SparklesIcon aria-hidden />
                <span>助手</span>
              </button>
            )}
          </span>
        </div>
      }
    />
  );
}
