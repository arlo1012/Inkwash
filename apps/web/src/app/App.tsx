import { useCallback, useEffect, useState } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js';
import { LayerProvider } from '@astryxdesign/core';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import { Center } from '@astryxdesign/core/Center';
import { Text } from '@astryxdesign/core/Text';
import type { GatewayCapabilities } from '@inkwash/core';
import { fetchCapabilities } from '../infra/api/gateway';
import { AUTH_ERROR_MESSAGES, normalizeAuthErrorCode } from '@inkwash/core';
import { loadAppPreferences, patchAppPreferences } from '../infra/storage/db';
import { AdminConsolePage } from '../features/admin/AdminConsolePage';
import ShellSideNavWorkbench from './shell-side-nav/page';
import LoginCardPage from './login-card/page';

const componentMessages = { 'zh-CN': zhCN };
const componentOverrides = {
  'zh-CN': { '@astryx.field.required': '*' },
};

const FALLBACK_CAPABILITIES: GatewayCapabilities = {
  authRequired: false,
  passcodeEnabled: false,
  oauthProviders: [],
  engineConfigured: false,
  user: null,
  isAdmin: false,
  credits: null,
  models: [],
};

function readInitialAuthError(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('authError');
  if (!raw) return null;
  params.delete('authError');
  const nextSearch = params.toString();
  const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
  window.history.replaceState({}, '', nextUrl);
  // G17: never render URL-controlled text; map the code to a known message.
  return AUTH_ERROR_MESSAGES[normalizeAuthErrorCode(raw)] ?? '登录未完成，请重试';
}

export function App() {
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'system'>('light');
  const [capabilities, setCapabilities] = useState<GatewayCapabilities | null>(null);
  const [authError, setAuthError] = useState<string | null>(() => readInitialAuthError());
  const [showLoginPage, setShowLoginPage] = useState<boolean>(
    () => window.location.pathname === '/login',
  );
  const [showAdminPage, setShowAdminPage] = useState<boolean>(
    () => window.location.pathname === '/admin',
  );

  const openAdminPage = useCallback(() => {
    setShowAdminPage(true);
    if (window.location.pathname !== '/admin') {
      window.history.pushState({}, '', '/admin');
    }
  }, []);

  const closeAdminPage = useCallback(() => {
    setShowAdminPage(false);
    if (window.location.pathname === '/admin') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setShowAdminPage(window.location.pathname === '/admin');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshCapabilities = useCallback(async () => {
    try {
      const caps = await fetchCapabilities();
      setCapabilities(caps);
      if (caps.user) {
        setShowLoginPage(false);
      }
    } catch {
      // Allow UI to stay usable in pure client-side offline/local mode if gateway isn't started yet
      setCapabilities(FALLBACK_CAPABILITIES);
    }
  }, []);

  useEffect(() => {
    void refreshCapabilities();
    void loadAppPreferences().then((p) => setThemeMode(p.themeMode));
  }, [refreshCapabilities]);

  const handleChangeThemeMode = (nextMode: 'light' | 'dark' | 'system') => {
    setThemeMode(nextMode);
    void patchAppPreferences({ themeMode: nextMode });
  };

  const mustAuthenticate = Boolean(capabilities && capabilities.authRequired && !capabilities.user);
  const shouldShowLogin = Boolean(capabilities && (mustAuthenticate || showLoginPage || authError));

  return (
    <Theme theme={stoneTheme} mode={themeMode}>
      <InternationalizationProvider
        locale="zh-CN"
        messages={componentMessages}
        overrides={componentOverrides}
      >
        <LayerProvider toast={{ position: 'bottomStart', maxVisible: 2 }}>
          {!capabilities ? (
            <Center axis="both" style={{ height: '100dvh' }}>
              <Text type="body" color="secondary">
                正在连接工作台服务…
              </Text>
            </Center>
          ) : shouldShowLogin ? (
            <LoginCardPage
              capabilities={capabilities}
              authError={authError}
              onLoginSuccess={async () => {
                setAuthError(null);
                setShowLoginPage(false);
                await refreshCapabilities();
              }}
              onContinueOpenAccess={
                !capabilities.authRequired
                  ? () => {
                      setAuthError(null);
                      setShowLoginPage(false);
                    }
                  : undefined
              }
            />
          ) : showAdminPage && capabilities.isAdmin ? (
            <AdminConsolePage
              capabilities={capabilities}
              onBackToWorkbench={closeAdminPage}
              onCapabilitiesRefresh={refreshCapabilities}
            />
          ) : (
            <ShellSideNavWorkbench
              capabilities={capabilities}
              themeMode={themeMode}
              onChangeThemeMode={handleChangeThemeMode}
              onRequireLogin={() => setShowLoginPage(true)}
              onCapabilitiesRefresh={refreshCapabilities}
              onOpenAdmin={capabilities.isAdmin ? openAdminPage : undefined}
            />
          )}
        </LayerProvider>
      </InternationalizationProvider>
    </Theme>
  );
}
