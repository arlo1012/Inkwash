import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { useAppSession } from './AppSessionContext';

export interface RouteGuardProps {
  children?: ReactNode;
}

export function RequireAuth({ children }: RouteGuardProps) {
  const { capabilities, isAuthenticated } = useAppSession();
  const location = useLocation();

  if (!capabilities) return null;
  if (!isAuthenticated) {
    return (
      <Navigate to="/login" state={{ from: `${location.pathname}${location.search}` }} replace />
    );
  }
  return children ? <>{children}</> : <Outlet />;
}

export function RequireAdmin({ children }: RouteGuardProps) {
  const { capabilities, isAuthenticated, isAdmin } = useAppSession();
  const location = useLocation();

  if (!capabilities) return null;
  if (!isAuthenticated) {
    return (
      <Navigate to="/login" state={{ from: `${location.pathname}${location.search}` }} replace />
    );
  }
  if (!isAdmin) {
    return <Navigate to="/account/credits" replace />;
  }
  return children ? <>{children}</> : <Outlet />;
}
