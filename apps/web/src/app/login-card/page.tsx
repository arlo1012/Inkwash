import {
  useEffect,
  useState,
  type ComponentType,
  type CSSProperties,
  type FormEvent,
  type SVGProps,
} from 'react';
import { ArrowLeftIcon, KeyIcon } from '@heroicons/react/24/outline';
import { VStack } from '@astryxdesign/core/Layout';
import { Center } from '@astryxdesign/core/Center';
import { Text, Heading } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { Banner } from '@astryxdesign/core/Banner';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { GatewayCapabilities } from '@inkwash/core';
import { TurnstileWidget } from '../../components/TurnstileWidget';
import { GatewayApiError } from '../../infra/api/http';
import { submitPasscodeLogin, verifyLoginTurnstile } from '../../infra/api/auth';
import './page.css';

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

export type AuthCardMode = 'login' | 'register';

export interface LoginCardPageProps {
  capabilities: GatewayCapabilities;
  initialMode?: AuthCardMode;
  authError?: string | null;
  onModeChange?: (mode: AuthCardMode) => void;
  onLoginSuccess?: () => void | Promise<void>;
  onBackToLanding?: () => void;
  onContinueOpenAccess?: () => void;
}

export default function LoginCardPage({
  capabilities,
  initialMode = 'login',
  authError,
  onModeChange,
  onLoginSuccess,
  onBackToLanding,
  onContinueOpenAccess,
}: LoginCardPageProps) {
  const allowRegistration = capabilities.allowRegistration !== false;
  const [requestedMode, setRequestedMode] = useState<AuthCardMode>(
    allowRegistration ? initialMode : 'login',
  );
  const [passcode, setPasscode] = useState('');
  const [passcodeError, setPasscodeError] = useState<string | null>(null);
  const [submittingPasscode, setSubmittingPasscode] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [startingOAuthId, setStartingOAuthId] = useState<string | null>(null);

  useEffect(() => {
    setRequestedMode(allowRegistration ? initialMode : 'login');
  }, [allowRegistration, initialMode]);

  const activeMode: AuthCardMode = allowRegistration ? requestedMode : 'login';

  const turnstileRequired = Boolean(
    capabilities.turnstile.enabled &&
    capabilities.turnstile.protectLogin &&
    capabilities.turnstile.siteKey,
  );
  const providers = capabilities.oauthProviders;
  const enabledProviders = providers.filter((p) => p.enabled);
  const anyOAuthEnabled = enabledProviders.length > 0;
  const anyLoginEnabled = anyOAuthEnabled || capabilities.passcodeEnabled;
  const visibleProviders = anyOAuthEnabled ? enabledProviders : providers;
  const displayError = passcodeError ?? authError ?? null;

  const handleSwitchMode = (next: AuthCardMode) => {
    if (!allowRegistration && next === 'register') return;
    if (next === activeMode) return;
    setRequestedMode(next);
    setPasscodeError(null);
    onModeChange?.(next);
  };

  const startOAuth = async (providerId: string) => {
    if (startingOAuthId) return;
    if (turnstileRequired) {
      if (!turnstileToken) {
        setPasscodeError('请先完成上方 Cloudflare 人机验证');
        return;
      }
      setStartingOAuthId(providerId);
      setPasscodeError(null);
      try {
        await verifyLoginTurnstile(turnstileToken);
      } catch (err) {
        setPasscodeError(err instanceof GatewayApiError ? err.message : '人机验证失败，请重新验证');
        setTurnstileToken(null);
        setTurnstileResetKey((k) => k + 1);
        setStartingOAuthId(null);
        return;
      }
    }
    const intentQuery = activeMode === 'register' ? '&intent=register' : '';
    window.location.assign(
      `/api/auth/login/${encodeURIComponent(providerId)}?returnTo=/${intentQuery}`,
    );
  };

  const handlePasscodeSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed || submittingPasscode) return;
    if (turnstileRequired && !turnstileToken) {
      setPasscodeError('请先完成 Cloudflare 人机验证');
      return;
    }
    setSubmittingPasscode(true);
    setPasscodeError(null);
    try {
      await submitPasscodeLogin(
        trimmed,
        turnstileRequired ? (turnstileToken ?? undefined) : undefined,
      );
      setPasscode('');
      if (onLoginSuccess) {
        await onLoginSuccess();
      } else {
        window.location.assign('/');
      }
    } catch (err) {
      setPasscodeError(err instanceof GatewayApiError ? err.message : '口令验证失败，请稍后重试');
      if (turnstileRequired) {
        setTurnstileToken(null);
        setTurnstileResetKey((k) => k + 1);
      }
    } finally {
      setSubmittingPasscode(false);
    }
  };

  const isRegisterMode = activeMode === 'register';
  const showModeToggle = allowRegistration && anyOAuthEnabled;
  const showFooterLinks = Boolean(onBackToLanding || onContinueOpenAccess);

  return (
    <Center role="main" axis="both" padding={6} style={pageStyle}>
      <VStack gap={4} hAlign="center" style={contentStyle}>
        {onBackToLanding ? (
          <button
            type="button"
            className="inkwash-auth-brand"
            aria-label="返回 Inkwash 介绍首页"
            onClick={onBackToLanding}
          >
            Inkwash
          </button>
        ) : (
          <Text type="large" weight="bold">
            Inkwash
          </Text>
        )}

        <Card padding={8} width="100%">
          <VStack gap={4} hAlign="stretch">
            {showModeToggle && (
              <div className="inkwash-auth-tabs" role="tablist" aria-label="登录或注册模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isRegisterMode}
                  data-active={!isRegisterMode}
                  className="inkwash-auth-tab"
                  onClick={() => handleSwitchMode('login')}
                >
                  登录
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isRegisterMode}
                  data-active={isRegisterMode}
                  className="inkwash-auth-tab"
                  onClick={() => handleSwitchMode('register')}
                >
                  注册
                </button>
              </div>
            )}

            <VStack gap={1} hAlign="center">
              <Heading level={2} accessibilityLevel={1}>
                {isRegisterMode ? '创建新账号' : '登录工作台'}
              </Heading>
              <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                {isRegisterMode
                  ? '使用第三方账号一键注册并进入工作台'
                  : capabilities.passcodeEnabled && !anyOAuthEnabled
                    ? '输入自用访问口令继续'
                    : '选择登录方式以进入创作工作台'}
              </Text>
            </VStack>

            {displayError && (
              <Banner status="error" title="操作未完成" description={displayError} />
            )}

            {!allowRegistration && (
              <Banner
                status="info"
                title="当前暂未开放自助注册"
                description="当前暂未开放自助注册，请联系管理员或使用已有账号登录。"
              />
            )}

            {!anyLoginEnabled && (
              <Banner
                status="warning"
                title="登录方式暂未启用"
                description="当前暂无可用的登录方式，请配置访问口令或联系管理员启用第三方登录。"
              />
            )}

            {!isRegisterMode && capabilities.passcodeEnabled && (
              <form onSubmit={(e) => void handlePasscodeSubmit(e)}>
                <VStack gap={2} hAlign="stretch">
                  <TextInput
                    label="访问口令"
                    type="password"
                    placeholder="输入自用访问口令"
                    value={passcode}
                    onChange={(value) => {
                      setPasscode(value);
                      if (passcodeError) setPasscodeError(null);
                    }}
                  />
                  <button type="submit" style={{ display: 'none' }} aria-hidden="true" />
                  <Button
                    label={submittingPasscode ? '正在验证...' : '口令登录'}
                    variant="primary"
                    size="lg"
                    width="100%"
                    icon={<Icon icon={KeyIcon} size="sm" />}
                    isDisabled={
                      submittingPasscode ||
                      !passcode.trim() ||
                      (turnstileRequired && !turnstileToken)
                    }
                    onClick={() => void handlePasscodeSubmit()}
                  />
                </VStack>
              </form>
            )}

            {!isRegisterMode && capabilities.passcodeEnabled && anyOAuthEnabled && (
              <Divider label="或使用第三方账号登录" />
            )}

            {(!capabilities.passcodeEnabled || anyOAuthEnabled) && (
              <VStack gap={2} hAlign="stretch">
                {visibleProviders.map((provider) => {
                  const IconComp = PROVIDER_ICON_MAP[provider.icon] ?? KeyIcon;
                  const actionLabel =
                    startingOAuthId === provider.id
                      ? isRegisterMode
                        ? '正在跳转注册…'
                        : '正在跳转登录…'
                      : isRegisterMode
                        ? `使用 ${provider.label} 注册`
                        : provider.buttonLabel;
                  return (
                    <Button
                      key={provider.id}
                      label={actionLabel}
                      variant={isRegisterMode ? 'primary' : 'secondary'}
                      size="lg"
                      width="100%"
                      icon={<Icon icon={IconComp} size="sm" />}
                      isDisabled={
                        !provider.enabled ||
                        startingOAuthId !== null ||
                        (turnstileRequired && !turnstileToken)
                      }
                      onClick={() => void startOAuth(provider.id)}
                    />
                  );
                })}
              </VStack>
            )}

            {turnstileRequired && (
              <VStack gap={1} hAlign="center">
                <TurnstileWidget
                  siteKey={capabilities.turnstile.siteKey}
                  action="login"
                  resetKey={turnstileResetKey}
                  onToken={(tok) => {
                    setTurnstileToken(tok);
                    if (tok && passcodeError) setPasscodeError(null);
                  }}
                  onError={(msg) => setPasscodeError(msg)}
                />
              </VStack>
            )}

            <Divider label="隐私与安全说明" />

            <span className="inkwash-meta-text" style={{ textAlign: 'center' }}>
              你的对话模型配置、API Key 及文章版本历史均保存在本机浏览器，不会上传至服务器。
            </span>

            {showFooterLinks && (
              <div className="inkwash-auth-footer-links">
                {onBackToLanding && (
                  <button
                    type="button"
                    className="inkwash-auth-footer-btn"
                    onClick={onBackToLanding}
                  >
                    <Icon icon={ArrowLeftIcon} size="sm" />
                    <span>返回介绍首页</span>
                  </button>
                )}
                {onBackToLanding && onContinueOpenAccess && (
                  <span className="inkwash-auth-footer-sep" aria-hidden="true">
                    ·
                  </span>
                )}
                {onContinueOpenAccess && (
                  <button
                    type="button"
                    className="inkwash-auth-footer-btn"
                    title={capabilities.authRequired ? '检测与精修仍需登录' : undefined}
                    onClick={onContinueOpenAccess}
                  >
                    {capabilities.authRequired ? '先看工作台' : '进入本地工作台'}
                  </button>
                )}
              </div>
            )}
          </VStack>
        </Card>
      </VStack>
    </Center>
  );
}
