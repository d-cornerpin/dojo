// ── State and actions for the Remote Access card; a refused action is reported to the user.

import { useState, useEffect } from 'react';
import * as api from '../../lib/api';

// ── Remote Access (Cloudflare Tunnel) ──

export type TunnelStatus = {
  enabled: boolean;
  mode: 'quick' | 'named';
  status: string;
  url: string | null;
  error: string | null;
  startedAt: number | null;
  cloudflaredInstalled: boolean;
};

export const useTunnel = () => {
  const [status, setStatus] = useState<TunnelStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'quick' | 'named'>('quick');
  const [token, setToken] = useState('');
  const [namedUrl, setNamedUrl] = useState('');
  const [acting, setActing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = async () => {
    const result = await api.request<TunnelStatus>('/system/tunnel');
    setLoading(false);
    if (!result.ok) {
      // A failed request must set an error: `status` stays null otherwise, which this card
      // draws as "cloudflared is not installed" and offers an install button.
      setLoadError(result.error);
      return;
    }
    setLoadError(null);
    setStatus(result.data);
    // Pre-fill the named URL field from the saved value (when in named mode)
    // so the user can see what's stored without re-typing it.
    const { mode: savedMode, url } = result.data;
    if (savedMode === 'named' && url) setNamedUrl((typed) => typed || url);
  };

  useEffect(() => { load(); }, []);

  // Follows the server's kind only when that changes, so a re-read keeps the person's pick.
  useEffect(() => { if (status?.mode) setMode(status.mode); }, [status?.mode]);

  // Poll while the tunnel is starting, or is turned on and not up yet.
  const waiting = status?.status === 'starting' || (status?.enabled === true && status.status !== 'active');
  useEffect(() => {
    if (!waiting) return;
    const interval = setInterval(load, 2000);
    return () => clearInterval(interval);
  }, [waiting]);

  const handleSaveNamedUrl = async () => {
    setActing(true);
    setActionError(null);
    try {
      const result = await api.request('/system/tunnel/named-url', {
        method: 'POST',
        body: JSON.stringify({ url: namedUrl.trim() || null }),
      });
      if (!result.ok) setActionError(result.error);
    } finally {
      await load();
      setActing(false);
    }
  };

  const handleEnable = async () => {
    setActing(true);
    setActionError(null);
    try {
      // A typed token carries the address with it. Without one, only a non-empty address is sent: the field
      // starts empty after a time on Quick, and sending that would wipe the stored address.
      const key = token.trim();
      const url = namedUrl.trim();
      if (mode === 'named' && (key || url)) {
        const saved = await api.request(key ? '/system/tunnel/token' : '/system/tunnel/named-url', {
          method: 'POST',
          body: JSON.stringify(key ? { token: key, url: url || null } : { url }),
        });
        if (!saved.ok) {
          setActionError(saved.error);
          return;
        }
      }
      const result = await api.request('/system/tunnel/enable', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      if (!result.ok) setActionError(result.error);
    } finally {
      await load();
      setActing(false);
    }
  };

  const handleDisable = async () => {
    setActing(true);
    setActionError(null);
    try {
      const result = await api.request('/system/tunnel/disable', { method: 'POST' });
      if (!result.ok) setActionError(result.error);
    } finally {
      await load();
      setActing(false);
    }
  };

  const handleInstall = async () => {
    setInstalling(true);
    setActionError(null);
    try {
      const result = await api.request('/setup/deps/install/cloudflared', { method: 'POST' });
      if (!result.ok) setActionError(result.error);
    } finally {
      await load();
      setInstalling(false);
    }
  };

  return {
    status, loading, loadError, mode, setMode, token, setToken, namedUrl, setNamedUrl,
    acting, installing, actionError, load,
    handleSaveNamedUrl, handleEnable, handleDisable, handleInstall,
  };
};
