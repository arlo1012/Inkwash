import { useState } from 'react';
import { PlusIcon, TagIcon } from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Token } from '@astryxdesign/core/Token';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface EntitiesPanelProps {
  projectTitle: string;
  isFolderProject: boolean;
  activeFileName: string | null;
  sharedEntities: string[];
  fileEntities: string[];
  onUpdateEntities: (entities: string[], scope: 'project' | 'file') => void;
}

function EntityTagEditor({
  title,
  description,
  entities,
  onChange,
}: {
  title: string;
  description: string;
  entities: string[];
  onChange: (next: string[]) => void;
}) {
  const [input, setInput] = useState('');

  const add = () => {
    const items = input
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 16);
    if (!items.length) return;
    onChange([...new Set([...entities, ...items])].slice(0, 200));
    setInput('');
  };

  return (
    <SettingsCard title={title}>
      <SettingsRow
        icon={TagIcon}
        title="添加保真专名词"
        description={description}
        detail={
          <VStack gap={3} align="stretch">
            <HStack gap={2} align="end">
              <div style={{ flex: 1, minWidth: 180 }}>
                <TextInput
                  label="新增专名"
                  isLabelHidden
                  placeholder="逗号、顿号或空格分隔，2～16 字"
                  value={input}
                  onChange={setInput}
                />
              </div>
              <Button
                label="添加"
                variant="secondary"
                icon={<Icon icon={PlusIcon} size="sm" />}
                onClick={add}
              />
            </HStack>

            {entities.length === 0 ? (
              <span className="inkwash-meta-text">
                暂未添加词条。添加后，每次改写将自动比对这些词是否缺失或频次骤降。
              </span>
            ) : (
              <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
                {entities.map((name) => (
                  <Token
                    key={name}
                    label={name}
                    onRemove={() => onChange(entities.filter((item) => item !== name))}
                  />
                ))}
              </HStack>
            )}
          </VStack>
        }
      />
    </SettingsCard>
  );
}

export function EntitiesPanel({
  projectTitle,
  isFolderProject,
  activeFileName,
  sharedEntities,
  fileEntities,
  onUpdateEntities,
}: EntitiesPanelProps) {
  return (
    <VStack gap={4} align="stretch">
      <EntityTagEditor
        title={
          isFolderProject ? `全项目共享词表 · ${projectTitle}` : `当前文稿词表 · ${projectTitle}`
        }
        description={
          isFolderProject
            ? '对文件夹内所有章节生效（适合主角名、核心地名与设定术语）。'
            : '对当前文稿所有版本与改写检查生效。'
        }
        entities={sharedEntities}
        onChange={(next) => onUpdateEntities(next, 'project')}
      />

      {isFolderProject && activeFileName && (
        <EntityTagEditor
          title={`当前文件补充词表 · ${activeFileName}`}
          description="仅对当前打开的文件生效，运行时自动与项目共享词表合并。"
          entities={fileEntities}
          onChange={(next) => onUpdateEntities(next, 'file')}
        />
      )}
    </VStack>
  );
}
