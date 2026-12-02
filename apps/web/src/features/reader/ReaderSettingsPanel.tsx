import { memo } from 'react';
import { useStableCallbacks } from '../../lib/useStableCallbacks';
import { Button } from '@astryxdesign/core/Button';
import { VStack } from '@astryxdesign/core/Layout';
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
    <VStack gap={3} style={{ width: 300 }}>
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

      <Slider
        label="字号"
        min={13}
        max={28}
        step={1}
        value={settings.fontSize}
        valueDisplay="text"
        formatValue={(v) => `${v}px`}
        onChange={(v: number) => onChange({ fontSize: v })}
      />
      <Slider
        label="行距"
        min={1.4}
        max={2.6}
        step={0.1}
        value={settings.lineHeight}
        valueDisplay="text"
        formatValue={(v) => v.toFixed(1)}
        onChange={(v: number) => onChange({ lineHeight: v })}
      />
      <Slider
        label="段距"
        min={0}
        max={2}
        step={0.1}
        value={settings.paragraphGap}
        valueDisplay="text"
        formatValue={(v) => `${v.toFixed(1)} 行`}
        onChange={(v: number) => onChange({ paragraphGap: v })}
      />
      <Slider
        label="版心宽度"
        min={480}
        max={1100}
        step={20}
        value={settings.contentWidth}
        valueDisplay="text"
        formatValue={(v) => `${v}px`}
        onChange={(v: number) => onChange({ contentWidth: v })}
      />

      <VStack gap={1.5}>
        <Switch
          label="首行缩进两字"
          size="sm"
          labelSpacing="spread"
          labelPosition="start"
          value={settings.indent}
          onChange={(v) => onChange({ indent: v })}
        />
        <Switch
          label="显示段号"
          size="sm"
          labelSpacing="spread"
          labelPosition="start"
          value={settings.showNumbers}
          onChange={(v) => onChange({ showNumbers: v })}
        />
        <Switch
          label="自动格式化文本"
          size="sm"
          labelSpacing="spread"
          labelPosition="start"
          value={settings.autoFormatText}
          onChange={(v) => onChange({ autoFormatText: v })}
        />
      </VStack>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">热区高亮</span>
        <SegmentedControl
          label="热区高亮"
          size="sm"
          layout="fill"
          value={settings.heat}
          onChange={(v) => onChange({ heat: v as ReaderHeatMode })}
        >
          <SegmentedControlItem value="all" label="全部" />
          <SegmentedControlItem value="active" label="仅当前" />
          <SegmentedControlItem value="off" label="关闭" />
        </SegmentedControl>
      </div>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">页边批注</span>
        <SegmentedControl
          label="页边批注"
          size="sm"
          layout="fill"
          value={settings.margin}
          onChange={(v) => onChange({ margin: v as ReaderMarginMode })}
        >
          <SegmentedControlItem value="auto" label="自动" />
          <SegmentedControlItem value="full" label="完整气泡" />
          <SegmentedControlItem value="compact" label="简洁标记" />
        </SegmentedControl>
      </div>

      {onFormatNow && (
        <Button
          label={canFormatNow ? '格式化文本' : '当前文本已格式化'}
          variant="secondary"
          size="sm"
          isDisabled={!canFormatNow || isFormatDisabled}
          onClick={onFormatNow}
        />
      )}

      <Button label="恢复默认" variant="ghost" size="sm" onClick={onReset} />
    </VStack>
  );
});

/** Lives inside an always-mounted popover, so keep it from re-rendering with the editor. */
export function ReaderSettingsPanel(props: ReaderSettingsPanelProps) {
  return <ReaderSettingsPanelInner {...useStableCallbacks(props)} />;
}
