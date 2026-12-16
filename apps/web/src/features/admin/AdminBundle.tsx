import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { AdminLayout } from './AdminLayout';

const ApiKeysTab = lazy(() => import('./tabs/ApiKeysTab').then((m) => ({ default: m.ApiKeysTab })));
const BillingTab = lazy(() => import('./tabs/BillingTab').then((m) => ({ default: m.BillingTab })));
const ColabTab = lazy(() => import('./tabs/ColabTab').then((m) => ({ default: m.ColabTab })));
const LogsTab = lazy(() => import('./tabs/LogsTab').then((m) => ({ default: m.LogsTab })));
const ModelsTab = lazy(() => import('./tabs/ModelsTab').then((m) => ({ default: m.ModelsTab })));
const OverviewTab = lazy(() => import('./tabs/OverviewTab').then((m) => ({ default: m.OverviewTab })));
const SensitiveWordsTab = lazy(() =>
  import('./tabs/SensitiveWordsTab').then((m) => ({ default: m.SensitiveWordsTab })),
);
const SystemConfigTab = lazy(() =>
  import('./tabs/SystemConfigTab').then((m) => ({ default: m.SystemConfigTab })),
);
const TracesTab = lazy(() => import('./tabs/TracesTab').then((m) => ({ default: m.TracesTab })));
const UsersTab = lazy(() => import('./tabs/UsersTab').then((m) => ({ default: m.UsersTab })));

export { AdminLayout };

export function AdminBundle() {
  return (
    <Suspense fallback={null}>
      <Routes>
        <Route element={<AdminLayout />}>
          <Route index element={<Navigate to="/admin/overview" replace />} />
          <Route path="overview" element={<OverviewTab />} />
          <Route path="models" element={<ModelsTab />} />
          <Route path="colab" element={<ColabTab />} />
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
    </Suspense>
  );
}

export default AdminBundle;
