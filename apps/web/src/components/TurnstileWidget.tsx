import { useEffect, useRef } from 'react';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: 'light' | 'dark' | 'auto';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  remove?: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<void> | null = null;

function ensureTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(
        'script[data-inkwash-turnstile="1"]',
      );
      if (existing) {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener(
          'error',
          () => reject(new Error('Turnstile script load failed')),
          {
            once: true,
          },
        );
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.dataset.inkwashTurnstile = '1';
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error('无法加载 Cloudflare Turnstile 验证脚本'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export interface TurnstileWidgetProps {
  siteKey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  resetKey?: number;
  onToken: (token: string | null) => void;
  onError?: (message: string) => void;
}

export function TurnstileWidget({
  siteKey,
  action,
  theme = 'auto',
  resetKey = 0,
  onToken,
  onError,
}: TurnstileWidgetProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onTokenRef = useRef(onToken);
  const onErrorRef = useRef(onError);
  onTokenRef.current = onToken;
  onErrorRef.current = onError;

  useEffect(() => {
    let cancelled = false;
    let widgetId: string | null = null;
    onTokenRef.current(null);

    void ensureTurnstileScript()
      .then(() => {
        if (cancelled || !hostRef.current || !window.turnstile) return;
        hostRef.current.innerHTML = '';
        widgetId = window.turnstile.render(hostRef.current, {
          sitekey: siteKey,
          action,
          theme,
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => {
            onTokenRef.current(null);
            onErrorRef.current?.('人机验证组件加载异常，请刷新重试');
          },
        });
      })
      .catch((err) => {
        if (!cancelled) {
          onErrorRef.current?.(err instanceof Error ? err.message : '人机验证加载失败');
        }
      });

    return () => {
      cancelled = true;
      if (widgetId && window.turnstile?.remove) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // Ignore teardown errors
        }
      }
    };
  }, [siteKey, action, theme, resetKey]);

  return <div ref={hostRef} />;
}
