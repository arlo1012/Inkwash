import { useEffect, useMemo, useState } from 'react';
import {
  ChatBubbleBottomCenterTextIcon,
  CheckCircleIcon,
  CheckIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { formatParagraphRanges, mergeParagraphNumbers, type ScanReport } from '@deai-studio/core';
import {
  formatAnnotationRange,
  formatAnnotationSummaryText,
  type MarginAnnotation,
} from './annotations';
import type { ArticleReviewController } from './useArticleReviewState';

type AnnotationFilter = 'all' | 'ai' | 'user';

export interface ReviewInspectorPanelProps {
  review: ArticleReviewController;
  scan: ScanReport | null;
  isBusy: boolean;
  hasContent: boolean;
  onScanNow: () => void;
}

export function ReviewInspectorPanel({
  review,
  scan,
  isBusy,
  hasContent,
  onScanNow,
}: ReviewInspectorPanelProps) {
  const [filter, setFilter] = useState<AnnotationFilter>('all');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [composeDraft, setComposeDraft] = useState('');

  const composeKey = review.composeNoteParagraphs?.join(',') ?? '';
  useEffect(() => {
    setComposeDraft('');
    if (composeKey) {
      setEditingNoteId(null);
    }
  }, [composeKey]);

  const annotations = review.built.annotations;
  const aiCount = useMemo(() => annotations.filter((a) => a.hasAiIssue).length, [annotations]);
  const userCount = useMemo(() => annotations.filter((a) => Boolean(a.userNote)).length, [annotations]);

  const visibleAnnotations = useMemo(() => {
    if (filter === 'ai') return annotations.filter((a) => a.hasAiIssue);
    if (filter === 'user') return annotations.filter((a) => Boolean(a.userNote));
    return annotations;
  }, [annotations, filter]);

  const selectedSet = useMemo(() => new Set(review.selectedNums), [review.selectedNums]);

  const editCharDelta =
    review.editingParaDraft.trim().length - review.editingOriginalText.trim().length;
  const editIsDirty =
    review.editingParaDraft.trim().length > 0 &&
    review.editingParaDraft.trim() !== review.editingOriginalText.trim();
  const editDeltaLabel =
    editCharDelta === 0
      ? '字数不变'
      : editCharDelta > 0
        ? `+${editCharDelta} 字`
        : `${editCharDelta} 字`;

  const composeRangeLabel = review.composeNoteParagraphs
    ? formatParagraphRanges(mergeParagraphNumbers(review.composeNoteParagraphs))
    : '';

  const openNoteEditor = (ann: MarginAnnotation) => {
    review.cancelComposeNote();
    review.focusAnnotation(ann.id, { scrollDoc: true });
    setEditingNoteId(ann.id);
    setNoteDraft(ann.userNote);
  };

  return (
    <div className="deai-inspector-body">
      {/* Sub-toolbar: Filter pills + One-click select all problems */}
      {annotations.length > 0 && (
        <div className="deai-inspector-subbar">
          <div className="deai-inspector-filters" role="tablist" aria-label="批注筛选">
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'all'}
              className="deai-filter-chip"
              data-active={filter === 'all' ? 'true' : 'false'}
              onClick={() => setFilter('all')}
            >
              全部 {annotations.length}
            </button>
            {aiCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'ai'}
                className="deai-filter-chip"
                data-active={filter === 'ai' ? 'true' : 'false'}
                onClick={() => setFilter('ai')}
              >
                AI 问题 {aiCount}
              </button>
            )}
            {userCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'user'}
                className="deai-filter-chip"
                data-active={filter === 'user' ? 'true' : 'false'}
                onClick={() => setFilter('user')}
              >
                我的批注 {userCount}
              </button>
            )}
          </div>

          <button
            type="button"
            className="deai-inspector-select-all"
            data-active={review.allProblemsSelected ? 'true' : 'false'}
            onClick={review.toggleSelectAllProblems}
          >
            <Icon icon={CheckCircleIcon} size="sm" />
            <span>
              {review.allProblemsSelected
                ? `取消全选 (${review.allProblemNums.length})`
                : `勾选全部 (${review.allProblemNums.length})`}
            </span>
          </button>
        </div>
      )}

      {/* Pinned Top Context Area: Inline Paragraph Edit Confirm OR Batch Annotation Composer */}
      {review.editingParaNum !== null && (
        <div className="deai-inspector-pinned-slot">
          <div className="deai-inspector-active-card">
            <div className="deai-inspector-card-head">
              <Text type="body" weight="semibold">
                正在编辑第 {review.editingParaNum} 段
              </Text>
              <span className="deai-meta-text">{editIsDirty ? editDeltaLabel : '未修改'}</span>
            </div>
            <Text type="body" color="secondary" style={{ fontSize: 13.5 }}>
              在左侧正文直接修改文字，完成后点击保存即可生成新版本。
            </Text>
            <div className="deai-inspector-editor-foot">
              <span className="deai-meta-text">Ctrl+S 保存 · Esc 取消</span>
              <HStack gap={1.5} vAlign="center">
                <Button
                  label="取消"
                  size="sm"
                  variant="ghost"
                  onClick={review.cancelParagraphEdit}
                />
                <Button
                  label="保存此段"
                  size="sm"
                  variant="primary"
                  isDisabled={!editIsDirty}
                  icon={<Icon icon={CheckIcon} size="sm" />}
                  onClick={review.saveParagraphEdit}
                />
              </HStack>
            </div>
          </div>
        </div>
      )}

      {review.composeNoteParagraphs && review.composeNoteParagraphs.length > 0 && (
        <div className="deai-inspector-pinned-slot">
          <div className="deai-inspector-active-card">
            <div className="deai-inspector-card-head">
              <Text type="body" weight="semibold">
                批注 {composeRangeLabel}
              </Text>
              {review.composeNoteParagraphs.length > 1 && (
                <span className="deai-meta-text">
                  共 {review.composeNoteParagraphs.length} 段
                </span>
              )}
            </div>
            <textarea
              autoFocus
              className="deai-inspector-textarea"
              aria-label={`为 ${composeRangeLabel} 添加批注`}
              placeholder="写下你对这些段落的评价或改写要求（发给助手精修时会自动带上）…"
              value={composeDraft}
              onChange={(e) => setComposeDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  if (composeDraft.trim()) {
                    review.commitComposeNote(composeDraft);
                    setComposeDraft('');
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  review.cancelComposeNote();
                }
              }}
            />
            <div className="deai-inspector-editor-foot">
              <span className="deai-meta-text">Ctrl+Enter 保存 · 可拖右下角调高</span>
              <HStack gap={1.5} vAlign="center">
                <Button
                  label="取消"
                  size="sm"
                  variant="ghost"
                  onClick={review.cancelComposeNote}
                />
                <Button
                  label="保存批注"
                  size="sm"
                  variant="primary"
                  isDisabled={!composeDraft.trim()}
                  onClick={() => {
                    review.commitComposeNote(composeDraft);
                    setComposeDraft('');
                  }}
                />
              </HStack>
            </div>
          </div>
        </div>
      )}

      {/* Main Scrollable List of Merged Annotations */}
      <div className="deai-inspector-scroll">
        {visibleAnnotations.length === 0 ? (
          <div className="deai-inspector-empty">
            {!hasContent ? (
              <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                导入或粘贴文稿后，AI 检测问题与你的段落批注都会集中显示在这里。
              </Text>
            ) : !scan && annotations.length === 0 ? (
              <VStack gap={2} hAlign="center">
                <Text type="body" weight="medium">
                  当前尚未检测文稿
                </Text>
                <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                  点击下方开始体检，或在左侧点击段号勾选段落、添加你自己的批注。
                </Text>
                <Button
                  label="开始检测"
                  variant="primary"
                  size="sm"
                  isLoading={isBusy}
                  icon={<Icon icon={SparklesIcon} size="sm" />}
                  onClick={onScanNow}
                />
              </VStack>
            ) : (
              <VStack gap={1.5} hAlign="center">
                <Text type="body" weight="medium">
                  {filter === 'all' ? '全文无待处理问题' : '当前筛选下暂无条目'}
                </Text>
                <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                  点击左侧段号（支持 Shift 连选）可随时为任意段落添加批注或发给助手精修。
                </Text>
              </VStack>
            )}
          </div>
        ) : (
          <div className="deai-inspector-list">
            {visibleAnnotations.map((ann) => {
              const isActive = ann.id === review.activeAnnotationId;
              const isEditingThis = editingNoteId === ann.id;
              const allSelected = ann.paragraphNumbers.every((n) => selectedSet.has(n));
              const aiText = formatAnnotationSummaryText(ann);
              const showDualLabels = Boolean(aiText && ann.userNote);

              return (
                <article
                  key={ann.id}
                  id={`inspector-ann-${ann.id}`}
                  className="deai-ann-card"
                  data-severity={ann.severity}
                  data-active={isActive || isEditingThis ? 'true' : 'false'}
                  onClick={() => review.focusAnnotation(ann.id, { scrollDoc: true })}
                >
                  <div className="deai-ann-card-head">
                    <div
                      className="deai-ann-card-range"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <CheckboxInput
                        label={formatAnnotationRange(ann)}
                        size="sm"
                        value={allSelected}
                        onChange={() => review.toggleSelectParagraphs(ann.paragraphNumbers)}
                      />
                      {ann.paragraphNumbers.length > 1 && (
                        <span className="deai-ann-count-muted">
                          共 {ann.paragraphNumbers.length} 段
                        </span>
                      )}
                    </div>

                    {ann.hasAiIssue && ann.maxAiProb !== null && ann.maxAiProb >= 0.05 ? (
                      <span className="deai-ann-pill" data-severity={ann.severity}>
                        AI {ann.maxAiProb.toFixed(2)}
                      </span>
                    ) : (
                      <span className="deai-ann-pill" data-severity="note">
                        我的批注
                      </span>
                    )}
                  </div>

                  {aiText && (
                    <div className="deai-ann-ai-copy">
                      {showDualLabels && <span className="deai-ann-inline-label">AI</span>}
                      <span>{aiText}</span>
                    </div>
                  )}

                  {isEditingThis ? (
                    <div
                      className="deai-ann-inline-editor"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <textarea
                        autoFocus
                        className="deai-inspector-textarea"
                        aria-label={`编辑 ${formatAnnotationRange(ann)} 的评价`}
                        placeholder="写下你的评价或修改思路（发给助手时会自动带上）…"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            review.saveUserNote(ann.paragraphNumbers, noteDraft);
                            setEditingNoteId(null);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingNoteId(null);
                          }
                        }}
                      />
                      <div className="deai-inspector-editor-foot">
                        <span className="deai-meta-text">Ctrl+Enter 保存</span>
                        <HStack gap={1} vAlign="center">
                          {ann.userNote && (
                            <Button
                              label="清除"
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                review.saveUserNote(ann.paragraphNumbers, '');
                                setEditingNoteId(null);
                              }}
                            />
                          )}
                          <Button
                            label="取消"
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditingNoteId(null)}
                          />
                          <Button
                            label="保存评价"
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              review.saveUserNote(ann.paragraphNumbers, noteDraft);
                              setEditingNoteId(null);
                            }}
                          />
                        </HStack>
                      </div>
                    </div>
                  ) : (
                    <>
                      {ann.userNote && (
                        <div
                          className="deai-ann-user-quote"
                          title="点击修改你的评价"
                          onClick={(e) => {
                            e.stopPropagation();
                            openNoteEditor(ann);
                          }}
                        >
                          {showDualLabels && (
                            <span className="deai-ann-inline-label" data-kind="user">
                              我的
                            </span>
                          )}
                          <span className="deai-ann-quote-text">{ann.userNote}</span>
                        </div>
                      )}

                      {/* Progressive disclosure: clean resting cards, spacious zero-truncation action bar on active card */}
                      {isActive && (
                        <div
                          className="deai-ann-card-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            label={ann.userNote ? '改评价' : '我来评价'}
                            size="sm"
                            variant="ghost"
                            icon={<Icon icon={ChatBubbleBottomCenterTextIcon} size="sm" />}
                            onClick={() => openNoteEditor(ann)}
                          />
                          <Button
                            label="发给助手"
                            size="sm"
                            variant="ghost"
                            icon={<Icon icon={SparklesIcon} size="sm" />}
                            onClick={() => review.sendAnnotationToAgent(ann)}
                          />
                          <Button
                            label="引擎精修"
                            size="sm"
                            variant="ghost"
                            isDisabled={isBusy}
                            icon={<Icon icon={WrenchScrewdriverIcon} size="sm" />}
                            onClick={() => review.patchAnnotationViaEngine(ann)}
                          />
                        </div>
                      )}
                    </>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
