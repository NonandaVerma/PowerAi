'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, getStoredTokens, setStoredTokens } from './api-client';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [organizations, setOrganizations] = useState([]);
  const [activeOrgId, setActiveOrgId] = useState(null);
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [wsStatus, setWsStatus] = useState('disconnected');
  const [liveEvents, setLiveEvents] = useState([]);

  const loadProjects = useCallback(async () => {
    try {
      const list = await api.getProjects();
      setProjects(list);
      setActiveProjectId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        return list[0]?.id || null;
      });
    } catch {
      setProjects([]);
    }
  }, []);

  const bootstrap = useCallback(async () => {
    const { accessToken, orgId } = getStoredTokens();
    if (!accessToken) {
      setLoading(false);
      return;
    }
    try {
      const me = await api.me();
      setUser(me.user);
      setOrganizations(me.organizations || []);
      const resolvedOrg =
        (orgId && me.organizations?.some((o) => o.id === orgId) ? orgId : me.organizations?.[0]?.id) || null;
      setActiveOrgId(resolvedOrg);
      setStoredTokens({ orgId: resolvedOrg });
      if (resolvedOrg) {
        await loadProjects();
      }
    } catch {
      setStoredTokens({ accessToken: null, refreshToken: null, orgId: null });
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [loadProjects]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Real-time WebSocket stream
  useEffect(() => {
    if (!user) return undefined;
    const { accessToken } = getStoredTokens();
    if (!accessToken) return undefined;

    const wsBase = process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:4000/ws';
    let ws;
    try {
      ws = new WebSocket(`${wsBase}?token=${encodeURIComponent(accessToken)}`);
      ws.onopen = () => setWsStatus('connected');
      ws.onclose = () => setWsStatus('disconnected');
      ws.onerror = () => setWsStatus('error');
      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data);
          setLiveEvents((prev) => [parsed, ...prev].slice(0, 30));
        } catch {
          // ignore malformed WS frames
        }
      };
    } catch {
      setWsStatus('error');
    }
    return () => {
      if (ws) ws.close();
    };
  }, [user]);

  const switchOrg = async (orgId) => {
    setActiveOrgId(orgId);
    setStoredTokens({ orgId });
    await loadProjects();
  };

  const login = async (email, password) => {
    const data = await api.login({ email, password });
    const firstOrgId = data.organizations?.[0]?.id || null;
    setStoredTokens({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      orgId: firstOrgId,
    });
    setUser(data.user);
    setOrganizations(data.organizations || []);
    setActiveOrgId(firstOrgId);
    if (firstOrgId) await loadProjects();
    return data;
  };

  const register = async (payload) => {
    const data = await api.register(payload);
    setStoredTokens({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      orgId: data.organization.id,
    });
    setUser(data.user);
    setOrganizations([data.organization]);
    setActiveOrgId(data.organization.id);
    setProjects([]);
    setActiveProjectId(null);
    return data;
  };

  const logout = () => {
    setStoredTokens({ accessToken: null, refreshToken: null, orgId: null });
    setUser(null);
    setOrganizations([]);
    setActiveOrgId(null);
    setProjects([]);
    setActiveProjectId(null);
  };

  const activeOrg = organizations.find((o) => o.id === activeOrgId) || null;
  const activeProject = projects.find((p) => p.id === activeProjectId) || null;

  return (
    <AuthContext.Provider
      value={{
        user,
        organizations,
        activeOrg,
        activeOrgId,
        switchOrg,
        projects,
        activeProject,
        activeProjectId,
        setActiveProjectId,
        refreshProjects: loadProjects,
        refreshAll: bootstrap,
        loading,
        login,
        register,
        logout,
        wsStatus,
        liveEvents,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
