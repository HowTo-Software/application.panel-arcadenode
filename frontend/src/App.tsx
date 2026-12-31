import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuthStore } from '@/stores/authStore'
import Layout from '@/components/Layout'
import Login from '@/pages/Login'
import Register from '@/pages/Register'
import ForgotPassword from '@/pages/ForgotPassword'
import ResetPassword from '@/pages/ResetPassword'
import Dashboard from '@/pages/Dashboard'
import Servers from '@/pages/Servers'
import ServerDetail from '@/pages/ServerDetail'
import Nodes from '@/pages/admin/Nodes'
import NodeDetail from '@/pages/admin/NodeDetail'
import Overview from '@/pages/admin/Overview'
import AdminServers from '@/pages/admin/AdminServers'
import Locations from '@/pages/admin/Locations'
import Mounts from '@/pages/admin/Mounts'
import Users from '@/pages/admin/Users'
import Eggs from '@/pages/admin/Eggs'
import Settings from '@/pages/Settings'
import NotFound from '@/pages/NotFound'

import { useI18n } from '@/i18n'
const Migrations = lazy(() => import('@/pages/admin/Migrations'))
const DeployWizard = lazy(() => import('@/pages/admin/DeployWizard'))
const ApiKeys = lazy(() => import('@/pages/admin/ApiKeys'))
const PanelSettings = lazy(() => import('@/pages/admin/PanelSettings'))
const ProvisioningPlans = lazy(() => import('@/pages/admin/ProvisioningPlans'))

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
  return isAuthenticated ? <>{children}</> : <Navigate to="/login" />
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuthStore()
  const isAdmin = user?.role === 'Admin' || user?.role === 'SuperAdmin'
  
  if (!isAuthenticated) return <Navigate to="/login" />
  if (!isAdmin) return <Navigate to="/" />
  
  return <>{children}</>
}

function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuthStore()
  if (!isAuthenticated) return <Navigate to="/login" />
  if (user?.role !== 'SuperAdmin') return <Navigate to="/" />
  return <>{children}</>
}

function App() {
  const { t } = useI18n()
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      
      <Route
        path="/"
        element={
          <PrivateRoute>
            <Layout />
          </PrivateRoute>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="servers" element={<Servers />} />
        <Route path="servers/:id" element={<ServerDetail />} />
        <Route path="settings" element={<Settings />} />
        
        {/* Admin Routes */}
        <Route
          path="admin/nodes"
          element={
            <AdminRoute>
              <Nodes />
            </AdminRoute>
          }
        />
        <Route
          path="admin/nodes/:id"
          element={
            <AdminRoute>
              <NodeDetail />
            </AdminRoute>
          }
        />
        <Route
          path="admin"
          element={
            <AdminRoute>
              <Overview />
            </AdminRoute>
          }
        />
        <Route
          path="admin/servers"
          element={
            <AdminRoute>
              <AdminServers />
            </AdminRoute>
          }
        />
        <Route
          path="admin/locations"
          element={
            <AdminRoute>
              <Locations />
            </AdminRoute>
          }
        />
        <Route
          path="admin/mounts"
          element={
            <SuperAdminRoute>
              <Mounts />
            </SuperAdminRoute>
          }
        />
        <Route
          path="admin/users"
          element={
            <AdminRoute>
              <Users />
            </AdminRoute>
          }
        />
        <Route
          path="admin/eggs"
          element={
            <AdminRoute>
              <Eggs />
            </AdminRoute>
          }
        />
        <Route
          path="admin/migrations"
          element={
            <AdminRoute>
              <Suspense fallback={<p role="status">{t('Carregando migrações…')}</p>}>
                <Migrations />
              </Suspense>
            </AdminRoute>
          }
        />
        <Route
          path="admin/deploy"
          element={
            <AdminRoute>
              <Suspense fallback={<p role="status">{t('Carregando criação de servidor…')}</p>}>
                <DeployWizard />
              </Suspense>
            </AdminRoute>
          }
        />
        <Route
          path="admin/api"
          element={
            <SuperAdminRoute>
              <Suspense fallback={<p role="status">{t('Carregando…')}</p>}>
                <ApiKeys />
              </Suspense>
            </SuperAdminRoute>
          }
        />
        <Route
          path="admin/settings"
          element={
            <SuperAdminRoute>
              <Suspense fallback={<p role="status">{t('Carregando…')}</p>}>
                <PanelSettings />
              </Suspense>
            </SuperAdminRoute>
          }
        />
        <Route
          path="admin/plans"
          element={
            <SuperAdminRoute>
              <Suspense fallback={<p role="status">{t('Carregando…')}</p>}>
                <ProvisioningPlans />
              </Suspense>
            </SuperAdminRoute>
          }
        />
      </Route>
      
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

export default App
