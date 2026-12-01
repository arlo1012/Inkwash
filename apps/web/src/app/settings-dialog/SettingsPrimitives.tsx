import { Children, type ComponentType, type ReactNode, type SVGProps } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { Stack, StackItem } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import * as stylex from '@stylexjs/stylex';

export type SettingsIconComponent = ComponentType<SVGProps<SVGSVGElement>>;

export const NARROW_VIEWPORT = '(max-width: 640px)';
export const CONTROL_WIDTH = 210;

const PANEL_CONTAINER = 'settings-panel';
const ROW_STACK = `@container ${PANEL_CONTAINER} (max-width: 480px)`;

export const settingsLayoutStyles = stylex.create({
  shell: {
    height: 'min(760px, calc(100dvh - 2rem))',
  },
  sideNav: {
    flexShrink: 0,
  },
  sideNavSection: {
    paddingBlock: 'var(--spacing-2)',
  },
  closeAnchor: {
    position: 'sticky',
    insetBlockStart: 0,
    zIndex: 1,
    height: 0,
  },
  closeBacking: {
    display: 'flex',
    backgroundColor: 'var(--color-background-surface)',
    borderRadius: 'var(--radius-element)',
  },
});

export const settingsRowStyles = stylex.create({
  panel: {
    containerType: 'inline-size',
    containerName: PANEL_CONTAINER,
  },
  line: {
    display: 'flex',
    flexDirection: { default: 'row', [ROW_STACK]: 'column' },
    alignItems: { default: 'center', [ROW_STACK]: 'stretch' },
    gap: { default: 'var(--spacing-3)', [ROW_STACK]: 'var(--spacing-2)' },
  },
  textColumn: {
    maxWidth: { default: 460, [ROW_STACK]: 'none' },
  },
  control: {
    flexShrink: 0,
  },
});

export function SettingsCard({ title, children }: { title?: string; children: ReactNode }) {
  const rows = Children.toArray(children);

  return (
    <VStack gap={2}>
      {title != null && <span className="inkwash-section-kicker">{title}</span>}
      <Card padding={0} width="100%" variant="muted">
        <VStack as="ul" role="list" gap={0}>
          {rows.map((item, index) => (
            <VStack key={index} as="li" gap={0}>
              {index > 0 && <Divider variant="subtle" />}
              {item}
            </VStack>
          ))}
        </VStack>
      </Card>
    </VStack>
  );
}

export function SettingsRow({
  title,
  titleAccessory,
  description,
  icon,
  control,
  detail,
}: {
  title: string;
  titleAccessory?: ReactNode;
  description?: ReactNode;
  icon: SettingsIconComponent;
  control?: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <VStack padding={4} gap={2}>
      <Stack xstyle={settingsRowStyles.line} data-settings-line>
        <StackItem size="fill">
          <HStack gap={2} align="start">
            <VStack paddingBlockStart={0.5}>
              <Icon icon={icon} size="sm" color="secondary" />
            </VStack>
            <VStack gap={1} xstyle={settingsRowStyles.textColumn}>
              {titleAccessory == null ? (
                <Text type="label">{title}</Text>
              ) : (
                <HStack gap={1.5} align="center" style={{ flexWrap: 'wrap' }}>
                  <Text type="label">{title}</Text>
                  {titleAccessory}
                </HStack>
              )}
              {description != null && <span className="inkwash-meta-text">{description}</span>}
            </VStack>
          </HStack>
        </StackItem>
        {control != null && (
          <VStack data-settings-control xstyle={settingsRowStyles.control}>
            {control}
          </VStack>
        )}
      </Stack>
      {detail}
    </VStack>
  );
}

export function SettingsPanelHeading({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <VStack gap={1}>
      <Heading level={2}>{title}</Heading>
      <Text type="body" color="secondary">
        {description}
      </Text>
    </VStack>
  );
}
