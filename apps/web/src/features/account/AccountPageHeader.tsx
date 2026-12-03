import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeftIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import '../admin/AdminConsolePage.css';

export interface AccountPageShellProps {
  title: string;
  description: string;
  isRefreshing: boolean;
  onRefresh: () => void;
  children: ReactNode;
}

export function AccountPageShell({
  title,
  description,
  isRefreshing,
  onRefresh,
  children,
}: AccountPageShellProps) {
  const navigate = useNavigate();

  return (
    <div className="inkwash-admin-viewport">
      <div className="inkwash-admin-header">
        <VStack gap={0.5}>
          <Heading level={3} accessibilityLevel={1}>
            {title}
          </Heading>
          <Text type="supporting" color="secondary">
            {description}
          </Text>
        </VStack>
        <HStack gap={1.5} vAlign="center">
          <IconButton
            size="sm"
            variant="ghost"
            label="刷新数据"
            tooltip="刷新数据"
            isLoading={isRefreshing}
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            onClick={onRefresh}
          />
          <Button
            size="sm"
            variant="secondary"
            label="返回文稿"
            icon={<Icon icon={ArrowLeftIcon} size="sm" />}
            onClick={() => void navigate('/workspace')}
          />
        </HStack>
      </div>
      {children}
    </div>
  );
}
