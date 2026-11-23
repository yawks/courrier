import { useMemo } from 'react';
import { useVault } from '../../../shared/security/VaultProvider';

export function useStatsArchiveLocation() {
  const { configSyncSettings, mailStatsArchiveEnabled } = useVault();
  const { serverUrl, username, password, recoveryKey } = configSyncSettings ?? {};
  return useMemo(() => mailStatsArchiveEnabled && serverUrl && username && password && recoveryKey
    ? { serverUrl, username, password, recoveryKey } : null,
  [mailStatsArchiveEnabled, serverUrl, username, password, recoveryKey]);
}
