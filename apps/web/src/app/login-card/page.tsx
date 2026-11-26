import type { ComponentType, CSSProperties, SVGProps } from 'react';
import { KeyIcon, SparklesIcon } from '@heroicons/react/24/outline';
import { VStack } from '@astryxdesign/core/Layout';
import { Center } from '@astryxdesign/core/Center';
import { Text, Heading } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { Banner } from '@astryxdesign/core/Banner';
import type { GatewayCapabilities } from '@deai-studio/core';

type SvgIconComponent = ComponentType<SVGProps<SVGSVGElement>>;

const GoogleIcon: SvgIconComponent = (props) => (
  <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" {...props}>
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
  </svg>
);

const LinuxdoIcon: SvgIconComponent = (props) => (
  <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" {...props}>
    <circle cx="12" cy="12" r="10" fill="#1C1C1E" />
    <path d="M5 10.2h14v3.6H5z" fill="#FFB003" />
    <path d="M6.2 7h11.6a8 8 0 00-11.6 0z" fill="#F5F5F7" />
    <path d="M6.2 17h11.6a8 8 0 01-11.6 0z" fill="#F5F5F7" />
  </svg>
);

const GitHubIcon: SvgIconComponent = (props) => (
  <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" {...props}>
    <path
      fill="currentColor"
      d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0112 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.27 10.27 0 0022 12.26C22 6.58 17.52 2 12 2z"
    />
  </svg>
);

const PROVIDER_ICON_MAP: Readonly<Record<string, SvgIconComponent>> = {
  google: GoogleIcon,
  linuxdo: LinuxdoIcon,
  github: GitHubIcon,
};

const pageStyle: CSSProperties = {
  minHeight: '100dvh',
  backgroundColor: 'var(--color-background-body)',
};

const contentStyle: CSSProperties = {
  width: '100%',
  maxWidth: 420,
};

export interface LoginCardPageProps {
  capabilities: GatewayCapabilities;
  authError?: string | null;
  onContinueOpenAccess?: () => void;
}

export default function LoginCardPage({
  capabilities,
  authError,
  onContinueOpenAccess,
}: LoginCardPageProps) {
  const providers = capabilities.oauthProviders;
  const anyEnabled = providers.some((p) => p.enabled);

  const startOAuth = (providerId: string) => {
    window.location.assign(`/api/auth/login/${encodeURIComponent(providerId)}?returnTo=/`);
  };

  return (
    <Center role="main" axis="both" padding={6} style={pageStyle}>
      <VStack gap={4} hAlign="center" style={contentStyle}>
        <VStack gap={2} hAlign="center">
          <Icon icon={SparklesIcon} size="lg" />
          <Text type="large" weight="bold">
            墨韵去味工坊 · De-AI Studio
          </Text>
        </VStack>

        <Card padding={8} width="100%">
          <VStack gap={4} hAlign="stretch">
            <VStack gap={1} hAlign="center">
              <Heading level={2} accessibilityLevel={1}>
                登录工作台
              </Heading>
              <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                请选择登录方式以继续使用文章检测与去味服务
              </Text>
            </VStack>

            {authError && (
              <Banner status="error" title="登录未完成" description={authError} />
            )}

            {!anyEnabled && (
              <Banner
                status="warning"
                title="登录方式暂未启用"
                description="当前暂无可用的第三方登录渠道，请联系管理员启用。"
              />
            )}

            <VStack gap={2} hAlign="stretch">
              {providers.map((provider) => {
                const IconComp = PROVIDER_ICON_MAP[provider.icon] ?? KeyIcon;
                return (
                  <Button
                    key={provider.id}
                    label={provider.buttonLabel}
                    variant="secondary"
                    size="lg"
                    width="100%"
                    icon={<Icon icon={IconComp} size="sm" />}
                    isDisabled={!provider.enabled}
                    onClick={() => startOAuth(provider.id)}
                  />
                );
              })}
            </VStack>

            <Divider label="隐私与安全说明" />

            <span className="deai-meta-text" style={{ textAlign: 'center' }}>
              你的对话模型配置、API Key 及文章版本历史均保存在本机浏览器，不会上传至服务器。
            </span>

            {!capabilities.authRequired && onContinueOpenAccess && (
              <Button
                label="返回工作台（当前已放开免登录）"
                variant="ghost"
                size="md"
                width="100%"
                onClick={onContinueOpenAccess}
              />
            )}
          </VStack>
        </Card>
      </VStack>
    </Center>
  );
}
