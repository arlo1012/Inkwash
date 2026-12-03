import {
  createId,
  createProfileFromPreset,
  DEFAULT_MAX_TOKENS,
  DEFAULT_PROVIDER_PRESET_ID,
  ProviderProfileSchema,
  type ProviderProfile,
} from '@inkwash/core';

const PROFILES_STORAGE_KEY = 'inkwash:llm-profiles:v1';
const ACTIVE_PROFILE_KEY = 'inkwash:active-llm-profile:v1';
const SESSION_KEYS_STORAGE_KEY = 'inkwash:llm-session-keys:v1';

const LEGACY_PROFILES_STORAGE_KEY = 'deai-studio:llm-profiles:v1';
const LEGACY_ACTIVE_PROFILE_KEY = 'deai-studio:active-llm-profile:v1';
const LEGACY_SESSION_KEYS_STORAGE_KEY = 'deai-studio:llm-session-keys:v1';

function migrateLegacyProviderStorage(): void {
  try {
    const legacyProfiles = window.localStorage.getItem(LEGACY_PROFILES_STORAGE_KEY);
    if (legacyProfiles && !window.localStorage.getItem(PROFILES_STORAGE_KEY)) {
      window.localStorage.setItem(PROFILES_STORAGE_KEY, legacyProfiles);
    }
    if (legacyProfiles !== null) {
      window.localStorage.removeItem(LEGACY_PROFILES_STORAGE_KEY);
    }

    const legacyActive = window.localStorage.getItem(LEGACY_ACTIVE_PROFILE_KEY);
    if (legacyActive && !window.localStorage.getItem(ACTIVE_PROFILE_KEY)) {
      window.localStorage.setItem(ACTIVE_PROFILE_KEY, legacyActive);
    }
    if (legacyActive !== null) {
      window.localStorage.removeItem(LEGACY_ACTIVE_PROFILE_KEY);
    }

    const legacySess = window.sessionStorage.getItem(LEGACY_SESSION_KEYS_STORAGE_KEY);
    if (legacySess && !window.sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY)) {
      window.sessionStorage.setItem(SESSION_KEYS_STORAGE_KEY, legacySess);
    }
    if (legacySess !== null) {
      window.sessionStorage.removeItem(LEGACY_SESSION_KEYS_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access failures
  }
}

/** G15: header values that carry credentials follow the profile's key storage policy. */
export function isSensitiveHeaderName(name: string): boolean {
  return /auth|token|key|secret|cookie|session|password|bearer|credential|signature|sig|apim|subscription|access|private|jwt|oauth|ticket|csrf|xsrf/i.test(
    name,
  );
}

/**
 * Creates a browser-side provider profile from a preset, defaulting `keyStorage` to `'session'`
 * so API keys and sensitive custom headers are not persisted to `localStorage` unless opted in.
 */
export function createBrowserProviderProfile(
  presetId: string = DEFAULT_PROVIDER_PRESET_ID,
  id: string = createId('llm'),
): ProviderProfile {
  const base = createProfileFromPreset(presetId, id);
  return {
    ...base,
    keyStorage: 'session',
    model: '',
    parameters: {
      ...base.parameters,
      maxTokens: base.parameters.maxTokens || DEFAULT_MAX_TOKENS,
    },
  };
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
      const rawArray: unknown = JSON.parse(raw);
      if (Array.isArray(rawArray)) {
        const loaded: ProviderProfile[] = [];
        for (const entry of rawArray as unknown[]) {
          const withDefaultStorage: unknown =
            entry && typeof entry === 'object' && !Array.isArray(entry)
              ? { keyStorage: 'session', ...(entry as Record<string, unknown>) }
              : entry;
          const parsed = ProviderProfileSchema.safeParse(withDefaultStorage);
          if (!parsed.success) continue;
          const p = parsed.data;
          loaded.push(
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
        profiles = loaded;
      }
    }
  } catch {
    profiles = [];
  }

  if (profiles.length === 0) {
    const defaultProfile = createBrowserProviderProfile(DEFAULT_PROVIDER_PRESET_ID);
    profiles = [defaultProfile];
    saveProviderProfiles(profiles, defaultProfile.id);
  }

  let savedActive: string | null = null;
  try {
    savedActive = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
  } catch {
    savedActive = null;
  }
  const activeProfileId = profiles.some((p) => p.id === savedActive)
    ? savedActive!
    : profiles[0]!.id;

  return { profiles, activeProfileId };
}

export function saveProviderProfiles(profiles: ProviderProfile[], activeProfileId: string): void {
  const sessionKeys = readSessionKeyMap();
  const nextSessionKeys: StoredSessionKeys = {};
  const persisted: ProviderProfile[] = [];

  for (const p of profiles) {
    const parsed = ProviderProfileSchema.safeParse(p);
    if (!parsed.success) {
      // Preserve existing session keys for temporarily invalid in-flight draft profiles
      if (p.id && sessionKeys[p.id]) {
        nextSessionKeys[p.id] = sessionKeys[p.id]!;
      }
      continue;
    }
    const valid = parsed.data;
    if (valid.keyStorage === 'session') {
      if (valid.apiKey) nextSessionKeys[valid.id] = valid.apiKey;
      persisted.push({
        ...valid,
        apiKey: '',
        customHeaders: valid.customHeaders.map((h) => {
          if (!isSensitiveHeaderName(h.name)) return h;
          if (h.value) nextSessionKeys[`${valid.id}${HEADER_KEY_SEP}${h.name}`] = h.value;
          return { ...h, value: '' };
        }),
      });
    } else {
      persisted.push(valid);
    }
  }

  writeSessionKeyMap(nextSessionKeys);
  try {
    if (persisted.length > 0 || profiles.length === 0) {
      window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(persisted));
    }
    window.localStorage.setItem(ACTIVE_PROFILE_KEY, activeProfileId);
  } catch {
    // Ignore storage quota errors
  }
}

export function clearAllLocalCredentials(): {
  profiles: ProviderProfile[];
  activeProfileId: string;
} {
  try {
    window.sessionStorage.removeItem(SESSION_KEYS_STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_SESSION_KEYS_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_PROFILES_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_ACTIVE_PROFILE_KEY);
  } catch {
    // Ignore storage access failures
  }
  const { profiles, activeProfileId } = loadProviderProfiles();
  const stripped = profiles.map((p) => ({
    ...p,
    apiKey: '',
    customHeaders: p.customHeaders.map((h) =>
      isSensitiveHeaderName(h.name) ? { ...h, value: '' } : h,
    ),
  }));
  saveProviderProfiles(stripped, activeProfileId);
  return { profiles: stripped, activeProfileId };
}
