import { VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { Markdown } from '@astryxdesign/core/Markdown';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import {
  ChatMessage,
  ChatMessageBubble,
  ChatMessageMetadata,
  ChatToolCalls,
} from '@astryxdesign/core/Chat';
import type { ChatTurn } from '@deai-studio/core';
import { mapToolStatus, TOOL_LABELS } from './toolLabels';

export interface ChatTurnItemProps {
  turn: ChatTurn;
  modelName: string;
  onInspectRevisionDiff: (revisionId: string) => void;
}

export function ChatTurnItem({ turn, modelName, onInspectRevisionDiff }: ChatTurnItemProps) {
  return (
    <ChatMessage
      sender={turn.role === 'user' ? 'user' : 'assistant'}
      name={turn.role === 'assistant' ? modelName : undefined}
    >
      {turn.role === 'assistant' && turn.reasoning && (
        <details
          style={{
            marginBottom: 6,
            padding: '6px 10px',
            borderRadius: 10,
            backgroundColor: 'var(--color-background-body)',
            border: '1px solid var(--color-border-subtle)',
          }}
        >
          <summary style={{ cursor: 'pointer', fontSize: 13.5, opacity: 0.75 }}>
            查看思考过程（{turn.reasoning.length} 字）
          </summary>
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              fontSize: 13.5,
              lineHeight: 1.6,
              margin: '6px 0 0',
              fontFamily: 'inherit',
              opacity: 0.85,
            }}
          >
            {turn.reasoning}
          </pre>
        </details>
      )}

      {turn.toolCalls.length > 0 && (
        <ChatToolCalls
          label={`执行记录 (${turn.toolCalls.length} 步)`}
          calls={turn.toolCalls.map((tc) => ({
            key: tc.id,
            name: TOOL_LABELS[tc.name] ?? tc.name,
            status: mapToolStatus(tc.status),
            target: tc.summary ?? tc.name,
            ...(tc.durationMs !== undefined
              ? {
                  duration:
                    tc.durationMs >= 1000
                      ? `${(tc.durationMs / 1000).toFixed(1)}s`
                      : `${tc.durationMs}ms`,
                }
              : {}),
            ...(tc.error ? { errorMessage: tc.error } : {}),
            resultDetail: (
              <VStack gap={1.5} style={{ padding: 6 }}>
                {tc.resultJson && (
                  <pre
                    className="deai-mono"
                    style={{
                      whiteSpace: 'pre-wrap',
                      margin: 0,
                      maxHeight: 220,
                      overflowY: 'auto',
                    }}
                  >
                    {tc.resultJson}
                  </pre>
                )}
                {tc.createdRevisionId && (
                  <Button
                    label="在左侧查看此版本对比"
                    size="sm"
                    variant="secondary"
                    onClick={() => onInspectRevisionDiff(tc.createdRevisionId!)}
                  />
                )}
              </VStack>
            ),
          }))}
        />
      )}

      {turn.content && (
        <ChatMessageBubble>
          {turn.role === 'user' ? (
            <Text type="body" style={{ whiteSpace: 'pre-wrap' }}>
              {turn.content}
            </Text>
          ) : (
            <Markdown>{turn.content}</Markdown>
          )}
        </ChatMessageBubble>
      )}

      {turn.role === 'assistant' && turn.linkedRevisionIds.length > 0 && (
        <div className="deai-turn-revisions">
          <span className="deai-meta-text">
            本轮产生 {turn.linkedRevisionIds.length} 个新版本：
          </span>
          {turn.linkedRevisionIds.map((id, i) => (
            <Button
              key={id}
              label={turn.linkedRevisionIds.length > 1 ? `查看改动 ${i + 1}` : '查看改动'}
              size="sm"
              variant="ghost"
              onClick={() => onInspectRevisionDiff(id)}
            />
          ))}
        </div>
      )}

      {turn.error && (
        <Banner
          status={turn.error.includes('中止') ? 'warning' : 'error'}
          title={turn.error.includes('中止') ? '本轮已中止' : '本轮执行遇到异常'}
          description={turn.error}
        />
      )}

      <ChatMessageMetadata timestamp={<Timestamp value={turn.createdAt} format="time" />} />
    </ChatMessage>
  );
}
