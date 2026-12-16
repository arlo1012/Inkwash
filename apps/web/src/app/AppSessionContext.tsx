import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  AUTH_ERROR_MESSAGES,
  normalizeAuthErrorCode,
  type GatewayCapabilities,
} from '@inkwash/core';
import { fetchCapabilities } from '../infra/api/auth';
import { loadAppPreferences, patchAppPreferences } from '../infra/storage/db';
import { invalidateSwrCache } from '../shared/swrCache';
import { preloadAdminBundle, preloadLoginCardPage, preloadWorkspaceBundle } from './routePreload';

export type ThemeMode = 'light' | 'dark' | 'system';

export const FALLBACK_CAPABILITIES: GatewayCapabilities = {
  authRequired: false,
  allowRegistration: true,
  showLandingPage: true,
  passcodeEnabled: false,
  oauthProviders: [],
  engineConfigured: false,
  user: null,
  isAdmin: false,
  canUploadTraces: false,
  credits: null,
  models: [],
  turnstile: {
    enabled: false,
    siteKey: '',
    protectLogin: true,
    protectCheckin: true,
  },
};

export interface AppSessionValue {
  capabilities: GatewayCapabilities | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  authError: string | null;
  clearAuthError: () => void;
  refreshCapabilities: () => Promise<GatewayCapabilities>;
  enteredOpenAccess: boolean;
  enterOpenAccess: () => void;
  requireLogin: (mode?: 'login' | 'register') => void;
  openLanding: () => void;
  openWorkbench: () => void;
  openAdmin: () => void;
}

const AppSessionContext = createContext<AppSessionValue | null>(null);

function scheduleIdle(task: () => void, delayMs = 6000): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let idleId: number | null = null;
  const timer = window.setTimeout(() => {
    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(task, { timeout: 3000 });
    } else {
      task();
    }
  }, delayMs);
  return () => {
    window.clearTimeout(timer);
    if (idleId !== null) win.cancelIdleCallback?.(idleId);
  };
}

export function AppSessionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();

  const [themeMode, setThemeModeState] = useState<ThemeMode>('light');
  const [capabilities, setCapabilities] = useState<GatewayCapabilities | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [enteredOpenAccess, setEnteredOpenAccess] = useState(false);

  const locationRef = useRef(location);
  locationRef.current = location;
  const lastUserIdRef = useRef<string | null>(null);

  // Map OAuth callback `?authError=<code>` to a known message and route to `/login`.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const raw = params.get('authError');
    if (!raw) return;
    const message = AUTH_ERROR_MESSAGES[normalizeAuthErrorCode(raw)] ?? '登录未完成，请重试';
    setAuthError(message);
    params.delete('authError');
    const nextSearch = params.toString();
    void navigate(`/login${nextSearch ? `?${nextSearch}` : ''}`, { replace: true });
  }, [location.search, navigate]);

  const refreshCapabilities = useCallback(async (): Promise<GatewayCapabilities> => {
    try {
      const caps = await fetchCapabilities();
      const nextUserId = caps.user?.id ?? null;
      if (lastUserIdRef.current !== nextUserId) {
        invalidateSwrCache();
        lastUserIdRef.current = nextUserId;
      }
      setCapabilities(caps);
      if (!caps.user) {
        setEnteredOpenAccess(false);
      }
      return caps;
    } catch {
      // Allow UI to stay usable in pure client-side offline/local mode if gateway isn't started yet.
      if (lastUserIdRef.current !== null) {
        invalidateSwrCache();
        lastUserIdRef.current = null;
      }
      setCapabilities(FALLBACK_CAPABILITIES);
      setEnteredOpenAccess(false);
      return FALLBACK_CAPABILITIES;
    }
  }, []);

  useEffect(() => {
    void refreshCapabilities();
    void loadAppPreferences().then((prefs) => setThemeModeState(prefs.themeMode));
  }, [refreshCapabilities]);

  const isAuthenticated = Boolean(capabilities?.user);
  const isAdmin = Boolean(capabilities?.isAdmin && capabilities?.user);

  // Preload likely next coarse bundles on idle so Workspace <-> Admin & Landing -> Login are instant.
  useEffect(() => {
    if (!capabilities) return;
    return scheduleIdle(() => {
      if (isAuthenticated) {
        void preloadWorkspaceBundle();
        if (isAdmin) {
          void preloadAdminBundle();
        }
      } else if (capabilities.showLandingPage === false) {
        void preloadWorkspaceBundle();
        void preloadLoginCardPage();
      } else {
        void preloadLoginCardPage();
      }
    });
  }, [capabilities, isAdmin, isAuthenticated]);

  const setThemeMode = useCallback((nextMode: ThemeMode) => {
    setThemeModeState(nextMode);
    void patchAppPreferences({ themeMode: nextMode });
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
  }, []);

  const enterOpenAccess = useCallback(() => {
    setAuthError(null);
    setEnteredOpenAccess(true);
  }, []);

  const requireLogin = useCallback(
    (requestedMode: 'login' | 'register' = 'login') => {
      const effectiveMode =
        requestedMode === 'register' && capabilities?.allowRegistration === false
          ? 'login'
          : requestedMode;
      const target = effectiveMode === 'register' ? '/register' : '/login';
      const current = locationRef.current;
      const from =
        current.pathname !== '/login' && current.pathname !== '/register'
          ? `${current.pathname}${current.search}`
          : '/';
      void navigate(target, { state: { from } });
    },
    [capabilities?.allowRegistration, navigate],
  );

  const openLanding = useCallback(() => {
    setAuthError(null);
    setEnteredOpenAccess(false);
    const landingAtRoot = !capabilities?.user && capabilities?.showLandingPage !== false;
    void navigate(landingAtRoot ? '/' : '/intro');
  }, [capabilities?.showLandingPage, capabilities?.user, navigate]);

  const openWorkbench = useCallback(() => {
    setAuthError(null);
    setEnteredOpenAccess(true);
    void navigate('/');
  }, [navigate]);

  const openAdmin = useCallback(() => {
    void navigate(isAdmin ? '/admin/overview' : '/account/credits');
  }, [isAdmin, navigate]);

  const value = useMemo<AppSessionValue>(
    () => ({
      capabilities,
      isLoading: capabilities === null,
      isAuthenticated,
      isAdmin,
      themeMode,
      setThemeMode,
      authError,
      clearAuthError,
      refreshCapabilities,
      enteredOpenAccess,
      enterOpenAccess,
      requireLogin,
      openLanding,
      openWorkbench,
      openAdmin,
    }),
    [
      capabilities,
      isAuthenticated,
      isAdmin,
      themeMode,
      setThemeMode,
      authError,
      clearAuthError,
      refreshCapabilities,
      enteredOpenAccess,
      enterOpenAccess,
      requireLogin,
      openLanding,
      openWorkbench,
      openAdmin,
    ],
  );

  return <AppSessionContext.Provider value={value}>{children}</AppSessionContext.Provider>;
}

export function useAppSession(): AppSessionValue {
  const ctx = useContext(AppSessionContext);
  if (!ctx) {
    throw new Error('useAppSession must be used inside AppSessionProvider');
  }
  return ctx;
}
