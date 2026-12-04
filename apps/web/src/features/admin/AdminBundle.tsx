import { Navigate, Route, Routes } from 'react-router';
import { AdminLayout } from './AdminLayout';
import { ApiKeysTab } from './tabs/ApiKeysTab';
import { BillingTab } from './tabs/BillingTab';
import { LogsTab } from './tabs/LogsTab';
import { ModelsTab } from './tabs/ModelsTab';
import { OverviewTab } from './tabs/OverviewTab';
import { SensitiveWordsTab } from './tabs/SensitiveWordsTab';
import { SystemConfigTab } from './tabs/SystemConfigTab';
import { TracesTab } from './tabs/TracesTab';
import { UsersTab } from './tabs/UsersTab';

export {
  AdminLayout,
  ApiKeysTab,
  BillingTab,
  LogsTab,
  ModelsTab,
  OverviewTab,
  SensitiveWordsTab,
  SystemConfigTab,
  TracesTab,
  UsersTab,
};

/**
 * Coarse single-chunk Admin bundle: statically bundles AdminLayout + all 8 tabs
 * so switching tabs inside `/admin/*` is 0ms synchronous with zero chunk waterfalls.
 */
export function AdminBundle() {
  return (
    <Routes>
      <Route element={<AdminLayout />}>
        <Route index element={<Navigate to="/admin/overview" replace />} />
        <Route path="overview" element={<OverviewTab />} />
        <Route path="models" element={<ModelsTab />} />
        <Route path="users" element={<UsersTab />} />
        <Route path="api-keys" element={<ApiKeysTab />} />
        <Route path="logs" element={<LogsTab />} />
        <Route path="traces" element={<TracesTab />} />
        <Route path="sensitive-words" element={<SensitiveWordsTab />} />
        <Route path="billing" element={<BillingTab />} />
        <Route path="system" element={<SystemConfigTab />} />
        <Route path="*" element={<Navigate to="/admin/overview" replace />} />
      </Route>
    </Routes>
  );
}

export default AdminBundle;
