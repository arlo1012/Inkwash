import {
  ChatBubbleLeftRightIcon,
  MoonIcon,
  PaintBrushIcon,
  SunIcon,
  ComputerDesktopIcon,
} from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { VStack } from '@astryxdesign/core/VStack';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface AppearancePanelProps {
  themeMode: 'light' | 'dark' | 'system';
  isChatOpen: boolean;
  onChangeThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  onToggleChatOpen: (open: boolean) => void;
}

export function AppearancePanel({
  themeMode,
  isChatOpen,
  onChangeThemeMode,
  onToggleChatOpen,
}: AppearancePanelProps) {
  return (
    <VStack gap={4} align="stretch">
      <SettingsCard title="外观与布局">
        <SettingsRow
          icon={PaintBrushIcon}
          title="色彩模式"
          description="在浅色、深色或跟随系统外观间自由切换。"
          control={
            <SegmentedControl
              label="色彩模式"
              size="sm"
              value={themeMode}
              onChange={(v) => {
                if (v === 'light' || v === 'dark' || v === 'system') {
                  onChangeThemeMode(v);
                }
              }}
            >
              <SegmentedControlItem
                value="light"
                label="浅色"
                icon={<Icon icon={SunIcon} size="sm" />}
              />
              <SegmentedControlItem
                value="dark"
                label="深色"
                icon={<Icon icon={MoonIcon} size="sm" />}
              />
              <SegmentedControlItem
                value="system"
                label="系统"
                icon={<Icon icon={ComputerDesktopIcon} size="sm" />}
              />
            </SegmentedControl>
          }
        />

        <SettingsRow
          icon={ChatBubbleLeftRightIcon}
          title="右侧对话协作栏"
          description="在桌面端显示或收起右侧 AI 协作对话面板。"
          control={
            <Switch
              label="右侧对话协作栏"
              isLabelHidden
              value={isChatOpen}
              onChange={onToggleChatOpen}
            />
          }
        />
      </SettingsCard>
    </VStack>
  );
}
