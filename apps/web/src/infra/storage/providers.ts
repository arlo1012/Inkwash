import {
  createId,
  createProfileFromPreset,
  ProviderProfileSchema,
  type ProviderProfile,
} from '@inkwash/core';
import { z } from 'zod';

const PROFILES_STORAGE_KEY = 'inkwash:llm-profiles:v1';
const ACTIVE_PROFILE_KEY = 'inkwash:active-llm-profile:v1';
const SESSION_KEYS_STORAGE_KEY = 'inkwash:llm-session-keys:v1';

function migrateLegacyProviderStorage(): void {
  try {
    if (!window.localStorage.getItem(PROFILES_STORAGE_KEY)) {
      const legacy = window.localStorage.getItem('deai-studio:llm-profiles:v1');
      if (legacy) window.localStorage.setItem(PROFILES_STORAGE_KEY, legacy);
    }
    if (!window.localStorage.getItem(ACTIVE_PROFILE_KEY)) {
      const legacyActive = window.localStorage.getItem('deai-studio:active-llm-profile:v1');
      if (legacyActive) window.localStorage.setItem(ACTIVE_PROFILE_KEY, legacyActive);
    }
    if (!window.sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY)) {
      const legacySess = window.sessionStorage.getItem('deai-studio:llm-session-keys:v1');
      if (legacySess) window.sessionStorage.setItem(SESSION_KEYS_STORAGE_KEY, legacySess);
    }
  } catch {
    // Ignore storage access failures
  }
}

/** G15: header values that carry credentials follow the profile's key storage policy. */
export function isSensitiveHeaderName(name: string): boolean {
  return /auth|token|key|secret|cookie|session|password|bearer/i.test(name);
}

const HEADER_KEY_SEP = '::hdr::';

interface StoredSessionKeys {
  [profileId: string]: string;
}

function readSessionKeyMap(): StoredSessionKeys {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StoredSessionKeys)
      : {};
  } catch {
    return {};
  }
}

function writeSessionKeyMap(map: StoredSessionKeys): void {
  try {
    window.sessionStorage.setItem(SESSION_KEYS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore private-mode storage quota failures
  }
}

/**
 * Loads all client-side LLM provider profiles.
 * Security boundary: these profiles and API keys exist strictly in the browser
 * and are NEVER transmitted to our backend gateway.
 */
export function loadProviderProfiles(): {
  profiles: ProviderProfile[];
  activeProfileId: string;
} {
  migrateLegacyProviderStorage();
  const sessionKeys = readSessionKeyMap();
  let profiles: ProviderProfile[] = [];

  try {
    const raw = window.localStorage.getItem(PROFILES_STORAGE_KEY);
    if (raw) {
      const parsed = z.array(ProviderProfileSchema).safeParse(JSON.parse(raw));
      if (parsed.success) {
        profiles = parsed.data.map((p) =>
          p.keyStorage === 'session'
            ? {
                ...p,
                apiKey: sessionKeys[p.id] ?? '',
                customHeaders: p.customHeaders.map((h) =>
                  isSensitiveHeaderName(h.name)
                    ? { ...h, value: sessionKeys[`${p.id}${HEADER_KEY_SEP}${h.name}`] ?? '' }
                    : h,
                ),
              }
            : p,
        );
      }
    }
  } catch {
    profiles = [];
  }

  if (profiles.length === 0) {
    const defaultCpa = createProfileFromPreset('custom-proxy', createId('llm'));
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      defaultCpa.baseUrl = `${window.location.protocol}//${host}:8317/v1`;
    }
    profiles = [defaultCpa];
    saveProviderProfiles(profiles, defaultCpa.id);
  }

  const savedActive = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
  const activeProfileId = profiles.some((p) => p.id === savedActive)
    ? savedActive!
    : profiles[0]!.id;

  return { profiles, activeProfileId };
}

export function saveProviderProfiles(profiles: ProviderProfile[], activeProfileId: string): void {
  const sessionKeys: StoredSessionKeys = {};
  const persisted = profiles.map((p) => {
    const valid = ProviderProfileSchema.parse(p);
    if (valid.keyStorage === 'session') {
      if (valid.apiKey) sessionKeys[valid.id] = valid.apiKey;
      return {
        ...valid,
        apiKey: '',
        customHeaders: valid.customHeaders.map((h) => {
          if (!isSensitiveHeaderName(h.name)) return h;
          if (h.value) sessionKeys[`${valid.id}${HEADER_KEY_SEP}${h.name}`] = h.value;
          return { ...h, value: '' };
        }),
      };
    }
    return valid;
  });

  writeSessionKeyMap(sessionKeys);
  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(persisted));
    window.localStorage.setItem(ACTIVE_PROFILE_KEY, activeProfileId);
  } catch {
    // Ignore storage quota errors
  }
}

export function clearAllLocalCredentials(): void {
  try {
    window.sessionStorage.removeItem(SESSION_KEYS_STORAGE_KEY);
    const { profiles, activeProfileId } = loadProviderProfiles();
    const stripped = profiles.map((p) => ({
      ...p,
      apiKey: '',
      customHeaders: p.customHeaders.map((h) =>
        isSensitiveHeaderName(h.name) ? { ...h, value: '' } : h,
      ),
    }));
    saveProviderProfiles(stripped, activeProfileId);
  } catch {
    // Ignore
  }
}
