const loadLandingPage = () => import('../features/landing/LandingPage');
const loadLoginCardPage = () => import('./login-card/page');
const loadWorkspaceBundle = () => import('./shell-side-nav/WorkspaceBundle');
const loadAdminBundle = () => import('../features/admin/AdminBundle');

let landingPromise: ReturnType<typeof loadLandingPage> | null = null;
let loginPromise: ReturnType<typeof loadLoginCardPage> | null = null;
let workspaceBundlePromise: ReturnType<typeof loadWorkspaceBundle> | null = null;
let adminBundlePromise: ReturnType<typeof loadAdminBundle> | null = null;

export function preloadLandingPage(): ReturnType<typeof loadLandingPage> {
  if (!landingPromise) {
    landingPromise = loadLandingPage();
  }
  return landingPromise;
}

export function preloadLoginCardPage(): ReturnType<typeof loadLoginCardPage> {
  if (!loginPromise) {
    loginPromise = loadLoginCardPage();
  }
  return loginPromise;
}

export function preloadWorkspaceBundle(): ReturnType<typeof loadWorkspaceBundle> {
  if (!workspaceBundlePromise) {
    workspaceBundlePromise = loadWorkspaceBundle();
  }
  return workspaceBundlePromise;
}

export function preloadAdminBundle(): ReturnType<typeof loadAdminBundle> {
  if (!adminBundlePromise) {
    adminBundlePromise = loadAdminBundle();
  }
  return adminBundlePromise;
}
