import { useCallback, useEffect, useState } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js';
import { LayerProvider } from '@astryxdesign/core';
import { stoneTheme } from '@astryxdesign/theme-stone/built';
import { Center } from '@astryxdesign/core/Center';
import { Text } from '@astryxdesign/core/Text';
import {
  AUTH_ERROR_MESSAGES,
  normalizeAuthErrorCode,
  type GatewayCapabilities,
} from '@inkwash/core';
import { fetchCapabilities } from '../infra/api/gateway';
import { loadAppPreferences, patchAppPreferences } from '../infra/storage/db';
import { AdminConsolePage } from '../features/admin/AdminConsolePage';
import { LandingPage } from '../features/landing/LandingPage';
import ShellSideNavWorkbench from './shell-side-nav/page';
import LoginCardPage, { type AuthCardMode } from './login-card/page';

const componentMessages = { 'zh-CN': zhCN };
const componentOverrides = {
  'zh-CN': { '@astryx.field.required': '*' },
};

const FALLBACK_CAPABILITIES: GatewayCapabilities = {
  authRequired: false,
  allowRegistration: true,
  showLandingPage: true,
  passcodeEnabled: false,
  oauthProviders: [],
  engineConfigured: false,
  user: null,
  isAdmin: false,
  credits: null,
  models: [],
  turnstile: {
    enabled: false,
    siteKey: '',
    protectLogin: true,
    protectCheckin: true,
  },
};

function readInitialAuthError(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('authError');
  if (!raw) return null;
  params.delete('authError');
  const nextSearch = params.toString();
  const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
  window.history.replaceState({}, '', nextUrl);
  // Never render URL-controlled text directly; map the code to a known message.
  return AUTH_ERROR_MESSAGES[normalizeAuthErrorCode(raw)] ?? '登录未完成，请重试';
}

function isConsolePath(pathname: string): boolean {
  return pathname === '/admin' || pathname === '/console';
}

function isIntroPath(pathname: string): boolean {
  return pathname === '/intro';
}

function readAuthViewFromPath(pathname: string): AuthCardMode | null {
  if (pathname === '/login') return 'login';
  if (pathname === '/register') return 'register';
  return null;
}

function isAuthPath(pathname: string): boolean {
  return pathname === '/login' || pathname === '/register';
}

export function App() {
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'system'>('light');
  const [capabilities, setCapabilities] = useState<GatewayCapabilities | null>(null);
  const [authError, setAuthError] = useState<string | null>(() => readInitialAuthError());
  const [authView, setAuthView] = useState<AuthCardMode | null>(() =>
    readAuthViewFromPath(window.location.pathname),
  );
  const [enteredOpenAccess, setEnteredOpenAccess] = useState(false);
  const [showIntroPage, setShowIntroPage] = useState<boolean>(() =>
    isIntroPath(window.location.pathname),
  );
  const [showAdminPage, setShowAdminPage] = useState<boolean>(() =>
    isConsolePath(window.location.pathname),
  );

  const openAdminPage = useCallback(() => {
    setShowAdminPage(true);
    setShowIntroPage(false);
    const targetPath = capabilities?.isAdmin ? '/admin' : '/console';
    if (!isConsolePath(window.location.pathname)) {
      window.history.pushState({}, '', targetPath);
    }
  }, [capabilities?.isAdmin]);

  const closeAdminPage = useCallback(() => {
    setShowAdminPage(false);
    setShowIntroPage(false);
    if (isConsolePath(window.location.pathname) || isIntroPath(window.location.pathname)) {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const openAuthView = useCallback(
    (requestedMode: AuthCardMode) => {
      const effectiveMode: AuthCardMode =
        requestedMode === 'register' && capabilities?.allowRegistration === false
          ? 'login'
          : requestedMode;
      setAuthView(effectiveMode);
      setShowIntroPage(false);
      const targetPath = effectiveMode === 'register' ? '/register' : '/login';
      if (window.location.pathname !== targetPath) {
        window.history.pushState({}, '', targetPath);
      }
    },
    [capabilities?.allowRegistration],
  );

  const syncAuthModeUrl = useCallback((mode: AuthCardMode) => {
    setAuthView(mode);
    const targetPath = mode === 'register' ? '/register' : '/login';
    if (window.location.pathname !== targetPath) {
      window.history.replaceState({}, '', targetPath);
    }
  }, []);

  const dismissAuthView = useCallback(() => {
    setAuthView(null);
    if (isAuthPath(window.location.pathname)) {
      const nextUrl = `/${window.location.search}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, []);

  const enterWorkbench = useCallback(() => {
    setAuthError(null);
    setShowIntroPage(false);
    setShowAdminPage(false);
    setAuthView(null);
    setEnteredOpenAccess(true);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  }, []);

  const openLandingPage = useCallback(() => {
    setAuthError(null);
    setEnteredOpenAccess(false);
    setAuthView(null);
    setShowAdminPage(false);
    const landingAtRoot = !capabilities?.user && capabilities?.showLandingPage !== false;
    if (landingAtRoot) {
      setShowIntroPage(false);
      if (window.location.pathname !== '/') {
        window.history.pushState({}, '', '/');
      }
    } else {
      setShowIntroPage(true);
      if (!isIntroPath(window.location.pathname)) {
        window.history.pushState({}, '', '/intro');
      }
    }
  }, [capabilities?.showLandingPage, capabilities?.user]);

  useEffect(() => {
    const onPopState = () => {
      setShowAdminPage(isConsolePath(window.location.pathname));
      setShowIntroPage(isIntroPath(window.location.pathname));
      setAuthView(readAuthViewFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshCapabilities = useCallback(async () => {
    try {
      const caps = await fetchCapabilities();
      setCapabilities(caps);
      if (caps.user) {
        dismissAuthView();
      } else {
        setEnteredOpenAccess(false);
        setShowIntroPage(isIntroPath(window.location.pathname));
        if (isConsolePath(window.location.pathname)) {
          setShowAdminPage(false);
          window.history.replaceState({}, '', '/');
        }
      }
    } catch {
      // Allow UI to stay usable in pure client-side offline/local mode if gateway isn't started yet
      setCapabilities(FALLBACK_CAPABILITIES);
      setEnteredOpenAccess(false);
    }
  }, [dismissAuthView]);

  useEffect(() => {
    void refreshCapabilities();
    void loadAppPreferences().then((p) => setThemeMode(p.themeMode));
  }, [refreshCapabilities]);

  const handleChangeThemeMode = (nextMode: 'light' | 'dark' | 'system') => {
    setThemeMode(nextMode);
    void patchAppPreferences({ themeMode: nextMode });
  };

  const isAuthenticated = Boolean(capabilities?.user);
  const showLandingDefault = capabilities?.showLandingPage !== false;
  const canBrowseWorkbenchUnauthed = Boolean(
    capabilities && (!showLandingDefault || !capabilities.authRequired),
  );
  const canEnterWorkspace = Boolean(
    capabilities &&
    (isAuthenticated || !showLandingDefault || (!capabilities.authRequired && enteredOpenAccess)),
  );
  const shouldShowAuthCard = Boolean(
    capabilities && !isAuthenticated && (authView !== null || Boolean(authError)),
  );
  const shouldShowLanding = Boolean(capabilities && (showIntroPage || !canEnterWorkspace));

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
          ) : shouldShowAuthCard ? (
            <LoginCardPage
              capabilities={capabilities}
              initialMode={authView ?? 'login'}
              authError={authError}
              onModeChange={syncAuthModeUrl}
              onLoginSuccess={async () => {
                setAuthError(null);
                dismissAuthView();
                await refreshCapabilities();
              }}
              onBackToLanding={openLandingPage}
              onContinueOpenAccess={canBrowseWorkbenchUnauthed ? enterWorkbench : undefined}
            />
          ) : shouldShowLanding ? (
            <LandingPage
              capabilities={capabilities}
              themeMode={themeMode}
              onChangeThemeMode={handleChangeThemeMode}
              onOpenLogin={() => openAuthView('login')}
              onOpenRegister={() => openAuthView('register')}
              onEnterWorkbench={
                isAuthenticated || canBrowseWorkbenchUnauthed ? enterWorkbench : undefined
              }
            />
          ) : showAdminPage && isAuthenticated ? (
            <AdminConsolePage
              capabilities={capabilities}
              themeMode={themeMode}
              onChangeThemeMode={handleChangeThemeMode}
              onBackToWorkbench={closeAdminPage}
              onCapabilitiesRefresh={refreshCapabilities}
            />
          ) : (
            <ShellSideNavWorkbench
              capabilities={capabilities}
              themeMode={themeMode}
              onChangeThemeMode={handleChangeThemeMode}
              onRequireLogin={() => openAuthView('login')}
              onOpenLanding={openLandingPage}
              onCapabilitiesRefresh={refreshCapabilities}
              onOpenAdmin={isAuthenticated ? openAdminPage : undefined}
            />
          )}
        </LayerProvider>
      </InternationalizationProvider>
    </Theme>
  );
}
