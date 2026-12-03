import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllLocalCredentials,
  createBrowserProviderProfile,
  isSensitiveHeaderName,
  loadProviderProfiles,
  saveProviderProfiles,
} from './providers';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('provider storage security & resilience (SEC-13, BUG-03)', () => {
  const origWindow = globalThis.window;
  let local: MemoryStorage;
  let session: MemoryStorage;

  beforeEach(() => {
    local = new MemoryStorage();
    session = new MemoryStorage();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        localStorage: local,
        sessionStorage: session,
        location: {
          hostname: '192.168.1.88',
          protocol: 'http:',
        },
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: origWindow,
    });
  });

  it('defaults initial profile to custom provider with empty model, 64k maxTokens, and session keyStorage', () => {
    const loaded = loadProviderProfiles();
    expect(loaded.profiles).toHaveLength(1);
    expect(loaded.profiles[0]!.presetId).toBe('custom');
    expect(loaded.profiles[0]!.name).toBe('自定义供应商');
    expect(loaded.profiles[0]!.model).toBe('');
    expect(loaded.profiles[0]!.parameters.maxTokens).toBe(65536);
    expect(loaded.profiles[0]!.keyStorage).toBe('session');

    const created = createBrowserProviderProfile('openai', 'llm_test');
    expect(created.keyStorage).toBe('session');
    expect(created.model).toBe('');
    expect(created.parameters.maxTokens).toBe(65536);
  });

  it('migrates legacy deai-studio:* keys and deletes the legacy entries', () => {
    const legacyProfile = createBrowserProviderProfile('openai', 'llm_legacy');
    local.setItem('deai-studio:llm-profiles:v1', JSON.stringify([legacyProfile]));
    local.setItem('deai-studio:active-llm-profile:v1', 'llm_legacy');
    session.setItem('deai-studio:llm-session-keys:v1', JSON.stringify({ llm_legacy: 'sk-sec' }));

    const loaded = loadProviderProfiles();
    expect(loaded.activeProfileId).toBe('llm_legacy');
    expect(loaded.profiles[0]!.apiKey).toBe('sk-sec');

    expect(local.getItem('deai-studio:llm-profiles:v1')).toBeNull();
    expect(local.getItem('deai-studio:active-llm-profile:v1')).toBeNull();
    expect(session.getItem('deai-studio:llm-session-keys:v1')).toBeNull();
  });

  it('broadens sensitive header detection and stores sensitive headers only in sessionStorage', () => {
    expect(isSensitiveHeaderName('Ocp-Apim-Subscription-Key')).toBe(true);
    expect(isSensitiveHeaderName('X-Client-Credential')).toBe(true);
    expect(isSensitiveHeaderName('X-Request-Signature')).toBe(true);
    expect(isSensitiveHeaderName('CF-Access-Client-Id')).toBe(true);
    expect(isSensitiveHeaderName('HTTP-Referer')).toBe(false);

    const p = {
      ...createBrowserProviderProfile('openai', 'llm_hdr'),
      apiKey: 'sk-live-123',
      customHeaders: [
        { name: 'Ocp-Apim-Subscription-Key', value: 'sub-secret-999' },
        { name: 'HTTP-Referer', value: 'https://inkwash.local' },
      ],
    };
    saveProviderProfiles([p], p.id);

    const rawLocal = JSON.parse(local.getItem('inkwash:llm-profiles:v1')!) as Array<{
      apiKey: string;
      customHeaders: Array<{ name: string; value: string }>;
    }>;
    expect(rawLocal[0]!.apiKey).toBe('');
    expect(rawLocal[0]!.customHeaders[0]!.value).toBe('');
    expect(rawLocal[0]!.customHeaders[1]!.value).toBe('https://inkwash.local');

    const reloaded = loadProviderProfiles();
    expect(reloaded.profiles[0]!.apiKey).toBe('sk-live-123');
    expect(reloaded.profiles[0]!.customHeaders[0]!.value).toBe('sub-secret-999');

    const cleared = clearAllLocalCredentials();
    expect(cleared.profiles[0]!.apiKey).toBe('');
    expect(cleared.profiles[0]!.customHeaders[0]!.value).toBe('');
    expect(loadProviderProfiles().profiles[0]!.apiKey).toBe('');
  });

  it('never throws ZodError when saving an invalid draft profile alongside a valid profile (BUG-03)', () => {
    const valid = createBrowserProviderProfile('openai', 'llm_valid');
    const invalidDraft = {
      ...createBrowserProviderProfile('custom', 'llm_invalid'),
      name: '',
      baseUrl: 'not-a-valid-url',
    };

    expect(() => saveProviderProfiles([valid, invalidDraft], valid.id)).not.toThrow();

    const reloaded = loadProviderProfiles();
    expect(reloaded.profiles.map((p) => p.id)).toEqual(['llm_valid']);
  });
});
