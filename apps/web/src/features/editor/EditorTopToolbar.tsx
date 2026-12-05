import type { ReactNode } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUpTrayIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  CloudArrowUpIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  PencilSquareIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { Popover } from '@astryxdesign/core/Popover';
import { INKWASH_TARGET_LEVELS, type InkwashPolicyConfig, type RevisionNode } from '@inkwash/core';
import type { WorkspaceSection } from '../../app/shell-side-nav/WorkspaceSideNav';
import { ReaderSettingsPanel } from '../reader/ReaderSettingsPanel';
import type { ReaderSettings } from '../reader/readerSettings';
import { WorkspaceTopbar } from '../workspace/components/WorkspaceTopbar';
import { ActionConfirmPopover } from './ActionConfirmPopover';
import { PolicyQuickPanel } from './PolicyQuickPanel';

const ZHUQUE_DETECT_URL = 'https://matrix.tencent.com/ai-detect/';

export interface TopbarQuickAction {
  kind: 'surgical' | 'assistant';
  label: string;
  title: string;
  confirmTitle?: string;
  confirmDescription?: string;
  confirmLabel?: string;
  onClick: () => void;
}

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
  canUploadTraces?: boolean;
  isTraceUploadedForHead?: boolean;
  diskSyncControl?: ReactNode;
  onOpenTreeDrawer: () => void;
  onScanNow: () => void;
  onToggleFullDocEdit: () => void;
  onCopyFullText: () => void;
  onOpenUploadTrace?: () => void;
  onChangePolicy: (next: InkwashPolicyConfig) => void;
  onOpenPolicySettings: () => void;
  onUpdateReaderSettings: (patch: Partial<ReaderSettings>) => void;
  onResetReaderSettings: () => void;
  onFormatNow: () => void;
  onRewriteViaEngine?: () => void;
  quickAction?: TopbarQuickAction;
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
  canUploadTraces = false,
  isTraceUploadedForHead = false,
  diskSyncControl,
  onOpenTreeDrawer,
  onScanNow,
  onToggleFullDocEdit,
  onCopyFullText,
  onOpenUploadTrace,
  onChangePolicy,
  onOpenPolicySettings,
  onUpdateReaderSettings,
  onResetReaderSettings,
  onFormatNow,
  onRewriteViaEngine,
  quickAction,
  onRequestImportFile,
  onExportMd,
  onToggleInspector,
}: EditorTopToolbarProps) {
  const policyShortLabel =
    policy.targetLevel === 'off' ? '体检' : INKWASH_TARGET_LEVELS[policy.targetLevel].shortLabel;
  const scanDisabled = isFullDocEdit || paragraphCount === 0 || isBusy;
  const rewriteDisabled =
    isBusy || isFullDocEdit || paragraphCount === 0 || policy.inkwashMode === 'llm-only';
  const quickDisabled = isBusy || isFullDocEdit || paragraphCount === 0;

  return (
    <WorkspaceTopbar
      label="正文标题栏"
      title={docTitle}
      activeSection={activeSection}
      onSelectSection={onSelectSection}
      isFolderProject={isFolderProject}
      onOpenTreeDrawer={onOpenTreeDrawer}
      isInspectorOpen={isInspectorOpen}
      onToggleInspector={onToggleInspector}
      diskSyncControl={diskSyncControl}
      showDiskSyncSep={!isEmptyDoc}
      meta={
        paragraphCount > 0 ? (
          <span
            className="inkwash-meta-text inkwash-topbar-meta"
            style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            {versionTag} · {paragraphCount} 段 · {revision.charCount} 字
          </span>
        ) : undefined
      }
      actions={
        <>
          {!isEmptyDoc && (
            <>
              <ActionConfirmPopover
                disabled={scanDisabled}
                title={hasScan ? '重新检测全文？' : '开始检测全文？'}
                description={`将调用检测模型评估全文 ${paragraphCount} 段（${revision.charCount} 字）。`}
                confirmLabel="确认检测"
                placement="below"
                alignment="start"
                onConfirm={onScanNow}
              >
                {(triggerProps) => (
                  <button
                    type="button"
                    {...triggerProps}
                    className="inkwash-act"
                    data-tone="primary"
                    disabled={scanDisabled}
                    aria-busy={isBusy || undefined}
                    title={hasScan ? '重新检测全文' : '开始检测全文'}
                  >
                    {isBusy ? (
                      <span className="inkwash-act-spin" aria-hidden />
                    ) : (
                      <SparklesIcon aria-hidden />
                    )}
                    <span>检测</span>
                  </button>
                )}
              </ActionConfirmPopover>
              {onRewriteViaEngine && (
                <ActionConfirmPopover
                  disabled={rewriteDisabled}
                  title="确认整章精修？"
                  description={`将调用去味引擎对全文 ${paragraphCount} 段（${revision.charCount} 字）重构精修并生成新版本。`}
                  confirmLabel="确认精修"
                  placement="below"
                  alignment="start"
                  onConfirm={onRewriteViaEngine}
                >
                  {(triggerProps) => (
                    <button
                      type="button"
                      {...triggerProps}
                      className="inkwash-act"
                      disabled={rewriteDisabled}
                      title="整章引擎精修（整章重构 + 滑窗精修，生成独立版本）"
                    >
                      <WrenchScrewdriverIcon aria-hidden />
                      <span>精修</span>
                    </button>
                  )}
                </ActionConfirmPopover>
              )}
              {quickAction &&
                (quickAction.kind === 'surgical' ? (
                  <ActionConfirmPopover
                    disabled={quickDisabled}
                    title={quickAction.confirmTitle ?? '确认定点精修？'}
                    description={quickAction.confirmDescription}
                    confirmLabel={quickAction.confirmLabel ?? '确认定修'}
                    placement="below"
                    alignment="start"
                    onConfirm={quickAction.onClick}
                  >
                    {(triggerProps) => (
                      <button
                        type="button"
                        {...triggerProps}
                        className="inkwash-act"
                        disabled={quickDisabled}
                        title={quickAction.title}
                      >
                        <WrenchScrewdriverIcon aria-hidden />
                        <span>{quickAction.label}</span>
                      </button>
                    )}
                  </ActionConfirmPopover>
                ) : (
                  <button
                    type="button"
                    className="inkwash-act"
                    disabled={quickDisabled}
                    title={quickAction.title}
                    onClick={quickAction.onClick}
                  >
                    <SparklesIcon aria-hidden />
                    <span>{quickAction.label}</span>
                  </button>
                ))}
              <button
                type="button"
                className="inkwash-act"
                disabled={isBusy && !isFullDocEdit}
                title={isFullDocEdit ? '切换回阅读审阅模式' : '切换为全文编辑模式'}
                onClick={onToggleFullDocEdit}
              >
                {isFullDocEdit ? (
                  <DocumentTextIcon aria-hidden />
                ) : (
                  <PencilSquareIcon aria-hidden />
                )}
                <span className="inkwash-act-compact-label">
                  {isFullDocEdit ? '审阅' : '编辑'}
                </span>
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
                <span className="inkwash-act-compact-label">
                  {isBodyCopied ? '完成' : '复制'}
                </span>
              </button>
            </>
          )}
          <Popover
            label="策略速调"
            placement="below"
            alignment="end"
            padding={2}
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
                title={`策略速调（当前：${INKWASH_TARGET_LEVELS[policy.targetLevel].label}）`}
              >
                <AdjustmentsHorizontalIcon aria-hidden />
                <span className="inkwash-act-compact-label">{policyShortLabel}</span>
              </button>
            )}
          </Popover>
          <Popover
            label="阅读设置"
            placement="below"
            alignment="end"
            padding={2}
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
          <DropdownMenu
            alignment="end"
            hasChevron={false}
            button={{
              label: '更多操作',
              tooltip: '更多操作',
              variant: 'ghost',
              size: 'sm',
              isIconOnly: true,
              icon: <Icon icon={EllipsisHorizontalIcon} size="sm" />,
            }}
            items={[
              {
                label: '朱雀检测',
                icon: <Icon icon={ArrowTopRightOnSquareIcon} size="sm" />,
                href: ZHUQUE_DETECT_URL,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              ...(!isEmptyDoc && canUploadTraces && onOpenUploadTrace
                ? [
                    {
                      label: isTraceUploadedForHead ? '重新上传' : '上传记录',
                      icon: <Icon icon={CloudArrowUpIcon} size="sm" />,
                      isDisabled: isBusy || paragraphCount === 0,
                      onClick: onOpenUploadTrace,
                    },
                  ]
                : []),
              {
                label: '导入文件',
                icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
                isDisabled: isBusy,
                onClick: onRequestImportFile,
              },
              ...(!isEmptyDoc
                ? [
                    {
                      label: '导出 MD',
                      icon: <Icon icon={ArrowDownTrayIcon} size="sm" />,
                      isDisabled: paragraphCount === 0,
                      onClick: onExportMd,
                    },
                  ]
                : []),
              { type: 'divider' },
              {
                label: '策略设置',
                icon: <Icon icon={AdjustmentsHorizontalIcon} size="sm" />,
                onClick: onOpenPolicySettings,
              },
            ]}
          />
        </>
      }
    />
  );
}
