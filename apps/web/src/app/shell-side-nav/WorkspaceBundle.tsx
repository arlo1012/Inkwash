import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth } from '../guards';
import { CreditLedgerPage } from '../../features/account/CreditLedgerPage';
import { CreditsOverviewPage } from '../../features/account/CreditsOverviewPage';
import { EngineCallsPage } from '../../features/account/EngineCallsPage';
import { UserApiKeysPage } from '../../features/account/UserApiKeysPage';
import { WorkspaceLayout } from './WorkspaceLayout';

export { CreditLedgerPage, CreditsOverviewPage, EngineCallsPage, UserApiKeysPage, WorkspaceLayout };

/**
 * Coarse single-chunk Workspace + Personal Account bundle: statically bundles
 * WorkspaceLayout + all 4 Account pages so switching between workbench and
 * `/account/*` is 0ms synchronous with zero Suspense flashes or chunk waterfalls.
 */
export function WorkspaceBundle() {
  return (
    <Routes>
      <Route element={<WorkspaceLayout />}>
        <Route index element={null} />
        <Route path="workspace" element={null} />
        <Route path="account" element={<RequireAuth />}>
          <Route index element={<Navigate to="/account/credits" replace />} />
          <Route path="credits" element={<CreditsOverviewPage />} />
          <Route path="ledger" element={<CreditLedgerPage />} />
          <Route path="calls" element={<EngineCallsPage />} />
          <Route path="api-keys" element={<UserApiKeysPage />} />
          <Route path="*" element={<Navigate to="/account/credits" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default WorkspaceBundle;
