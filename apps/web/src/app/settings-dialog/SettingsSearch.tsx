import { useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronRightIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { rtlStyles } from '@astryxdesign/core/utils';
import {
  findPanelConfig,
  SEARCHABLE_SETTINGS,
  type SearchableSetting,
  type SettingsPanelId,
} from './registry';

export function useSettingsSearch(onSelectPanel: (panel: SettingsPanelId) => void) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const normalized = query.trim().toLowerCase();
  const isActive = normalized.length > 0;

  const results = useMemo(() => {
    if (!isActive) return [];
    return SEARCHABLE_SETTINGS.filter(
      (s) =>
        s.title.toLowerCase().includes(normalized) ||
        s.description.toLowerCase().includes(normalized) ||
        findPanelConfig(s.panel).label.toLowerCase().includes(normalized),
    );
  }, [isActive, normalized]);

  const safeIndex = results.length > 0 ? Math.min(activeIndex, results.length - 1) : 0;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!isActive || results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((safeIndex + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((safeIndex - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = results[safeIndex];
      if (target) {
        onSelectPanel(target.panel);
        setQuery('');
      }
    }
  };

  return {
    query,
    setQuery: (v: string) => {
      setQuery(v);
      setActiveIndex(0);
    },
    isActive,
    results,
    activeIndex: safeIndex,
    setActiveIndex,
    activeResultId:
      isActive && results.length > 0 ? `settings-search-result-${safeIndex}` : undefined,
    onKeyDown,
  };
}

export type SettingsSearchController = ReturnType<typeof useSettingsSearch>;

export function SettingsSearchInput({ search }: { search: SettingsSearchController }) {
  return (
    <TextInput
      label="搜索设置项"
      isLabelHidden
      placeholder="搜索设置项…"
      size="sm"
      width="100%"
      hasClear
      startIcon={MagnifyingGlassIcon}
      role="combobox"
      aria-autocomplete="list"
      aria-controls="settings-search-results"
      aria-expanded={search.isActive ? search.results.length > 0 : false}
      aria-activedescendant={search.activeResultId}
      value={search.query}
      onChange={search.setQuery}
      onKeyDown={search.onKeyDown}
    />
  );
}

export function SettingsSearchResults({
  results,
  activeIndex,
  onActiveIndexChange,
  onSelect,
}: {
  results: SearchableSetting[];
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onSelect: (setting: SearchableSetting) => void;
}) {
  if (results.length === 0) {
    return (
      <VStack id="settings-search-results" gap={1} padding={2}>
        <Text type="label">未找到匹配设置</Text>
        <span className="inkwash-meta-text">试试搜索“供应商”、“策略”、“阈值”或“外观”。</span>
      </VStack>
    );
  }

  return (
    <VStack
      as="ul"
      gap={0}
      id="settings-search-results"
      role="listbox"
      aria-label="设置搜索结果"
      isScrollable
    >
      {results.map((setting, index) => (
        <ListItem
          key={`${setting.panel}-${setting.title}`}
          id={`settings-search-result-${index}`}
          role="option"
          aria-selected={index === activeIndex}
          label={setting.title}
          description={`${findPanelConfig(setting.panel).label} · ${setting.description}`}
          startContent={<Icon icon={setting.icon} size="sm" color="secondary" />}
          endContent={
            <Icon icon={ChevronRightIcon} size="sm" color="secondary" xstyle={rtlStyles.mirror} />
          }
          isSelected={index === activeIndex}
          onMouseEnter={() => onActiveIndexChange(index)}
          onClick={() => onSelect(setting)}
        />
      ))}
    </VStack>
  );
}
