import { memo } from 'react';
import { useStableCallbacks } from '../../lib/useStableCallbacks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Slider } from '@astryxdesign/core/Slider';
import { Switch } from '@astryxdesign/core/Switch';
import {
  READER_FONT_LABELS,
  READER_THEME_LABELS,
  type ReaderFont,
  type ReaderHeatMode,
  type ReaderMarginMode,
  type ReaderSettings,
  type ReaderTheme,
} from './readerSettings';
import './ReaderSettingsPanel.css';

export interface ReaderSettingsPanelProps {
  settings: ReaderSettings;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onReset: () => void;
  canFormatNow?: boolean;
  isFormatDisabled?: boolean;
  onFormatNow?: () => void;
}

const THEMES: ReaderTheme[] = ['paper', 'white', 'green', 'sepia', 'night'];

/** Web-novel style reading preferences (typography, page width, background, review overlays). */
const ReaderSettingsPanelInner = memo(function ReaderSettingsPanelInner({
  settings,
  onChange,
  onReset,
  canFormatNow = false,
  isFormatDisabled = false,
  onFormatNow,
}: ReaderSettingsPanelProps) {
  return (
    <VStack gap={1.5} className="inkwash-compact-popover" style={{ width: 248 }}>
      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">背景</span>
        <div className="inkwash-reader-theme-swatches" role="radiogroup" aria-label="阅读背景">
          {THEMES.map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={settings.theme === t}
              className="inkwash-reader-swatch"
              data-theme={t}
              data-active={settings.theme === t ? 'true' : 'false'}
              title={READER_THEME_LABELS[t]}
              onClick={() => onChange({ theme: t })}
            >
              <span>{READER_THEME_LABELS[t]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">字体</span>
        <SegmentedControl
          label="字体"
          size="sm"
          layout="fill"
          value={settings.font}
          onChange={(v) => onChange({ font: v as ReaderFont })}
        >
          {(Object.keys(READER_FONT_LABELS) as ReaderFont[]).map((f) => (
            <SegmentedControlItem key={f} value={f} label={READER_FONT_LABELS[f]} />
          ))}
        </SegmentedControl>
      </div>

      <VStack gap={0.5}>
        <div className="inkwash-popover-slider-row">
          <span className="inkwash-popover-label">字号</span>
          <Slider
            label="字号"
            isLabelHidden
            valueDisplay="none"
            min={13}
            max={28}
            step={1}
            value={settings.fontSize}
            onChange={(v: number) => onChange({ fontSize: v })}
          />
          <span className="inkwash-popover-val">{settings.fontSize}px</span>
        </div>
        <div className="inkwash-popover-slider-row">
          <span className="inkwash-popover-label">行距</span>
          <Slider
            label="行距"
            isLabelHidden
            valueDisplay="none"
            min={1.4}
            max={2.6}
            step={0.1}
            value={settings.lineHeight}
            onChange={(v: number) => onChange({ lineHeight: v })}
          />
          <span className="inkwash-popover-val">{settings.lineHeight.toFixed(1)}</span>
        </div>
        <div className="inkwash-popover-slider-row">
          <span className="inkwash-popover-label">段距</span>
          <Slider
            label="段距"
            isLabelHidden
            valueDisplay="none"
            min={0}
            max={2}
            step={0.1}
            value={settings.paragraphGap}
            onChange={(v: number) => onChange({ paragraphGap: v })}
          />
          <span className="inkwash-popover-val">{settings.paragraphGap.toFixed(1)}行</span>
        </div>
        <div className="inkwash-popover-slider-row">
          <span className="inkwash-popover-label">版心</span>
          <Slider
            label="版心宽度"
            isLabelHidden
            valueDisplay="none"
            min={50}
            max={100}
            step={5}
            value={settings.contentWidth}
            onChange={(v: number) => onChange({ contentWidth: v })}
          />
          <span className="inkwash-popover-val">{settings.contentWidth}%</span>
        </div>
      </VStack>

      <VStack gap={0.5}>
        <div className="inkwash-popover-switch-row">
          <span className="inkwash-popover-label">首行缩进</span>
          <Switch
            label="首行缩进两字"
            isLabelHidden
            size="sm"
            value={settings.indent}
            onChange={(v) => onChange({ indent: v })}
          />
        </div>
        <div className="inkwash-popover-switch-row">
          <span className="inkwash-popover-label">显示段号</span>
          <Switch
            label="显示段号"
            isLabelHidden
            size="sm"
            value={settings.showNumbers}
            onChange={(v) => onChange({ showNumbers: v })}
          />
        </div>
        <div className="inkwash-popover-switch-row">
          <span className="inkwash-popover-label">自动格式化</span>
          <Switch
            label="自动格式化文本"
            isLabelHidden
            size="sm"
            value={settings.autoFormatText}
            onChange={(v) => onChange({ autoFormatText: v })}
          />
        </div>
      </VStack>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">热区</span>
        <SegmentedControl
          label="热区高亮"
          size="sm"
          layout="fill"
          value={settings.heat}
          onChange={(v) => onChange({ heat: v as ReaderHeatMode })}
        >
          <SegmentedControlItem value="all" label="全部" />
          <SegmentedControlItem value="active" label="当前" />
          <SegmentedControlItem value="off" label="关闭" />
        </SegmentedControl>
      </div>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">批注</span>
        <SegmentedControl
          label="页边批注"
          size="sm"
          layout="fill"
          value={settings.margin}
          onChange={(v) => onChange({ margin: v as ReaderMarginMode })}
        >
          <SegmentedControlItem value="auto" label="自动" />
          <SegmentedControlItem value="full" label="气泡" />
          <SegmentedControlItem value="compact" label="标记" />
        </SegmentedControl>
      </div>

      <HStack hAlign="between" vAlign="center" style={{ paddingTop: 2 }}>
        {onFormatNow ? (
          <button
            type="button"
            className="inkwash-act"
            data-tone="subtle"
            title={canFormatNow ? '格式化当前正文排版' : '当前文本已格式化'}
            disabled={!canFormatNow || isFormatDisabled}
            onClick={onFormatNow}
          >
            {canFormatNow ? '格式化' : '已格式化'}
          </button>
        ) : (
          <span />
        )}
        <button type="button" className="inkwash-act" onClick={onReset}>
          恢复默认
        </button>
      </HStack>
    </VStack>
  );
});

/** Lives inside an always-mounted popover, so keep it from re-rendering with the editor. */
export function ReaderSettingsPanel(props: ReaderSettingsPanelProps) {
  return <ReaderSettingsPanelInner {...useStableCallbacks(props)} />;
}
