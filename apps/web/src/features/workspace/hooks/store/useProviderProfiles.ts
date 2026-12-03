import { useCallback, useState } from 'react';
import type { ProviderProfile } from '@inkwash/core';
import { loadProviderProfiles, saveProviderProfiles } from '../../../../infra/storage/providers';

export function useProviderProfiles() {
  const [providerState, setProviderState] = useState<{
    profiles: ProviderProfile[];
    activeProfileId: string;
  }>(() => loadProviderProfiles());

  const saveProfiles = useCallback((profiles: ProviderProfile[], activeProfileId: string) => {
    setProviderState({ profiles, activeProfileId });
    saveProviderProfiles(profiles, activeProfileId);
  }, []);

  const selectProfile = useCallback(
    (profileId: string) => saveProfiles(providerState.profiles, profileId),
    [providerState.profiles, saveProfiles],
  );

  return {
    providerState,
    saveProfiles,
    selectProfile,
  };
}
