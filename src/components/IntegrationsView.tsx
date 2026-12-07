import React, { useCallback, useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  CheckCircle2,
  FlaskConical,
  Link2,
  PlugZap,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { formatBrisbaneDateTime, generateId } from '../lib/calculations';
import { db } from '../lib/firebase';
import { cleanPayload, clearTestEnvironmentData, logAudit } from '../lib/firestoreOps';
import { IntegrationEvent } from '../types';

interface ServerIntegrationStatus {
  google_maps: { configured: boolean; requiredEnvVars: string[] };
  stripe: { configured: boolean; webhookConfigured?: boolean; requiredEnvVars: string[] };
  ubereats: { configured: boolean; webhookConfigured?: boolean; requiredEnvVars: string[] };
  doordash: { configured: boolean; webhookConfigured?: boolean; requiredEnvVars: string[] };
  accounting: { configured: boolean; requiredEnvVars: string[] };
  notifications: { smsConfigured: boolean; emailConfigured: boolean; requiredEnvVars: string[] };
}

type ProviderKey = IntegrationEvent['provider'];

const PROVIDERS: Array<{
  key: ProviderKey;
  name: string;
  description: string;
  webhookPath?: string;
  envHints: string[];
}> = [
  {
    key: 'ubereats',
    name: 'Uber Eats',
    description: 'Receive live Uber Eats webhook orders, sync menu pricing, and reconcile commissions.',
    webhookPath: '/api/webhooks/ubereats',
    envHints: ['UBEREATS_CLIENT_ID', 'UBEREATS_CLIENT_SECRET', 'UBEREATS_WEBHOOK_SECRET'],
  },
  {
    key: 'doordash',
    name: 'DoorDash',
    description: 'Receive live DoorDash webhook orders, accept/update prep status, and track settlements.',
    webhookPath: '/api/webhooks/doordash',
    envHints: ['DOORDASH_DEVELOPER_ID', 'DOORDASH_SIGNING_SECRET'],
  },
  {
    key: 'google_maps',
    name: 'Google Maps (Places & Routes)',
    description: 'Driving-distance calculation and Brisbane address autocomplete for verified delivery fees.',
    envHints: ['GOOGLE_MAPS_SERVER_API_KEY'],
  },
  {
    key: 'stripe',
    name: 'Stripe Online Payments',
    description: 'Verified server-side Checkout sessions and HMAC-signed payment confirmation webhooks.',
    webhookPath: '/api/webhooks/stripe',
    envHints: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
  },
  {
    key: 'accounting',
    name: 'Accounting Export (Xero / MYOB)',
    description: 'Push GST-reconciled daily sales journals and operating expenses or export CSV/Excel.',
    envHints: ['ACCOUNTING_WEBHOOK_URL'],
  },
  {
    key: 'notifications',
    name: 'SMS & Email Notifications',
    description: 'Customer order confirmation emails and SMS delivery status updates.',
    envHints: ['SMTP_HOST / TWILIO_ACCOUNT_SID'],
  },
];

export function IntegrationsView() {
  const {
    privateSettings,
    integrationEvents,
    environment,
    setEnvironment,
    userAccount,
    isOwner,
    addToast,
  } = useApp();

  const [serverStatus, setServerStatus] = useState<ServerIntegrationStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [testingKey, setTestingKey] = useState<ProviderKey | null>(null);
  const [editingProvider, setEditingProvider] = useState<ProviderKey | null>(null);
  const [storeIdInput, setStoreIdInput] = useState('');
  const [modeInput, setModeInput] = useState<'sandbox' | 'live'>('sandbox');
  const [notesInput, setNotesInput] = useState('');
  const [clearingTest, setClearingTest] = useState(false);

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/integrations/status');
      if (res.ok) {
        const data = (await res.json()) as ServerIntegrationStatus;
        setServerStatus(data);
      }
    } catch {
      addToast('warning', 'Could not reach backend status endpoint.');
    } finally {
      setLoadingStatus(false);
    }
  }, [addToast]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleToggleEnabled = async (key: ProviderKey) => {
    if (!userAccount) return;
    const current = privateSettings.integrations?.[key] || { enabled: false, mode: 'sandbox' as const };
    const nextEnabled = !current.enabled;
    const nextIntegrations = {
      ...(privateSettings.integrations || {}),
      [key]: {
        ...current,
        enabled: nextEnabled,
      },
    };
    const { id: _ignoreId, ...rest } = privateSettings;
    try {
      await setDoc(
        doc(db, 'restaurant_settings', 'private'),
        cleanPayload({
          ...rest,
          scope: 'private',
          integrations: nextIntegrations,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `${key.replace('_', ' ')} ${nextEnabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to update integration toggle.');
    }
  };

  const openConfigure = (key: ProviderKey) => {
    const curr = privateSettings.integrations?.[key];
    setEditingProvider(key);
    setStoreIdInput(curr?.storeId || '');
    setModeInput(curr?.mode || 'sandbox');
    setNotesInput(curr?.notes || '');
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProvider || !userAccount) return;
    const current = privateSettings.integrations?.[editingProvider] || { enabled: false };
    const nextIntegrations = {
      ...(privateSettings.integrations || {}),
      [editingProvider]: {
        ...current,
        storeId: storeIdInput.trim(),
        mode: modeInput,
        notes: notesInput.trim(),
      },
    };
    const { id: _ignoreId, ...rest } = privateSettings;
    try {
      await setDoc(
        doc(db, 'restaurant_settings', 'private'),
        cleanPayload({
          ...rest,
          scope: 'private',
          integrations: nextIntegrations,
          updatedAt: serverTimestamp(),
        })
      );
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'INTEGRATION_CONFIGURED',
        resourceType: 'restaurant_settings',
        resourceId: 'private',
        details: `Updated non-secret metadata for ${editingProvider} (${modeInput})`,
        environment,
      });
      setEditingProvider(null);
      addToast('success', 'Integration settings saved (secrets remain strictly in server environment variables).');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Could not save config.');
    }
  };

  const handleTestConnection = async (key: ProviderKey) => {
    if (!userAccount) return;
    setTestingKey(key);
    try {
      const res = await fetch('/api/integrations/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: key }),
      });
      const data = await res.json();
      const ok = Boolean(data.ok);

      await setDoc(
        doc(db, 'integration_events', generateId('intev')),
        cleanPayload({
          provider: key,
          eventType: 'connection_test',
          status: ok ? 'processed' : 'failed',
          environment,
          summary: data.message || (ok ? 'Connection verified.' : 'Server credentials not configured.'),
          errorMessage: ok ? undefined : data.message,
          createdAt: serverTimestamp(),
        })
      );

      if (ok) {
        addToast('success', data.message || 'Connection verified.');
      } else {
        addToast('warning', data.message || 'Not connected — configure server environment variables.');
      }
      await fetchStatus();
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTestingKey(null);
    }
  };

  const handleClearTestEnv = async () => {
    if (!userAccount || !isOwner) return;
    setClearingTest(true);
    try {
      const deleted = await clearTestEnvironmentData(userAccount);
      addToast('success', `Cleared ${deleted} isolated Test Environment record(s). Production data untouched.`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to clear Test Environment.');
    } finally {
      setClearingTest(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white border border-slate-200 rounded-xl p-5">
        <div>
          <h1 className="text-xl font-bold text-navy-950 font-display">
            External Integrations & Test Environment
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            All external services are optional and disabled by default. API keys and webhook secrets are read strictly from server environment variables—never stored in browser code or Firestore.
          </p>
        </div>
        <button
          onClick={fetchStatus}
          disabled={loadingStatus}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-navy-950 hover:bg-slate-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} /> Refresh Status
        </button>
      </div>

      {/* Integration Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {PROVIDERS.map((prov) => {
          const status = serverStatus?.[prov.key];
          const connected = status
            ? 'configured' in status
              ? Boolean(status.configured)
              : Boolean(status.smsConfigured || status.emailConfigured)
            : false;
          const envHints = status?.requiredEnvVars?.length ? status.requiredEnvVars : prov.envHints;
          const localCfg = privateSettings.integrations?.[prov.key];
          const enabled = Boolean(localCfg?.enabled);

          return (
            <div
              key={prov.key}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-lg bg-navy-950 text-yolk-400 flex items-center justify-center">
                      <PlugZap className="w-4 h-4" />
                    </div>
                    <div>
                      <h2 className="font-bold text-navy-950 text-sm">{prov.name}</h2>
                      <div className="flex items-center gap-1.5 mt-0.5 text-xs">
                        {connected ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Connected
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
                            <XCircle className="w-3.5 h-3.5 text-slate-400" /> Not Connected
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => handleToggleEnabled(prov.key)}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors ${
                      enabled
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-slate-50 border-slate-200 text-slate-500'
                    }`}
                  >
                    {enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                <p className="text-xs text-slate-600 leading-relaxed">{prov.description}</p>

                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] space-y-1">
                  <div className="font-semibold text-slate-700">Server Env Variables:</div>
                  <div className="font-mono text-slate-500 break-all">{envHints.join(', ')}</div>
                  {prov.webhookPath && (
                    <div className="text-slate-500 pt-0.5">
                      Webhook endpoint: <span className="font-mono text-navy-950">{prov.webhookPath}</span>
                    </div>
                  )}
                  {localCfg?.storeId && (
                    <div className="text-slate-600">
                      Store ID: <span className="font-mono">{localCfg.storeId}</span> ({localCfg.mode || 'sandbox'})
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                <button
                  onClick={() => openConfigure(prov.key)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg text-navy-950 hover:bg-slate-50"
                >
                  <Settings2 className="w-3.5 h-3.5" /> Configure
                </button>
                <button
                  onClick={() => handleTestConnection(prov.key)}
                  disabled={testingKey === prov.key}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-navy-950 text-yolk-400 rounded-lg hover:bg-navy-900 disabled:opacity-50"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {testingKey === prov.key ? 'Testing...' : 'Test Connection'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Configure Modal */}
      {editingProvider && (
        <div className="fixed inset-0 z-50 bg-navy-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveConfig}
            className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-base font-bold text-navy-950 capitalize">
              Configure {editingProvider.replace('_', ' ')}
            </h3>
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Never paste API secrets here. Add secret keys to your server environment secrets panel; use this form only for non-secret Store IDs and Sandbox/Live mode metadata.
              </span>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Mode</label>
              <select
                value={modeInput}
                onChange={(e) => setModeInput(e.target.value as 'sandbox' | 'live')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="sandbox">Sandbox / Testing</option>
                <option value="live">Live Production</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Store / Merchant Reference ID (Non-Secret)
              </label>
              <input
                type="text"
                value={storeIdInput}
                onChange={(e) => setStoreIdInput(e.target.value)}
                placeholder="e.g. eggtown-coopers-plains"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Admin Notes</label>
              <textarea
                rows={2}
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                placeholder="Account manager contact or rollout notes"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingProvider(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold bg-navy-950 text-yolk-400 rounded-lg hover:bg-navy-900"
              >
                Save Metadata
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Isolated Test Environment Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center">
              <FlaskConical className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-navy-950">Isolated Test Environment Sandbox</h2>
              <p className="text-xs text-slate-600">
                Verify simulated Uber Eats / DoorDash webhooks, simulated online card payments, and delivery distance quotes without touching Production sales or reports.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setEnvironment(environment === 'test' ? 'production' : 'test')}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-navy-950 hover:bg-slate-50"
            >
              Switch to {environment === 'test' ? 'Production' : 'Test Environment'}
            </button>
            {isOwner && (
              <button
                onClick={handleClearTestEnv}
                disabled={clearingTest}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {clearingTest ? 'Clearing...' : 'Clear Test Data'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Integration Sync & Webhook Logs */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
          <h2 className="text-sm font-bold text-navy-950">
            Integration Sync History & Error Logs ({environment})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Time</th>
                <th className="px-4 py-3 text-left">Provider</th>
                <th className="px-4 py-3 text-left">Event</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {integrationEvents.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                    No integration events logged yet. Click &ldquo;Test Connection&rdquo; on any card above to log a check.
                  </td>
                </tr>
              ) : (
                integrationEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatBrisbaneDateTime(ev.createdAt)}
                    </td>
                    <td className="px-4 py-3 font-semibold uppercase text-xs text-navy-950">
                      {ev.provider.replace('_', ' ')}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{ev.eventType}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 text-xs font-semibold rounded uppercase ${
                          ev.status === 'processed'
                            ? 'bg-emerald-100 text-emerald-800'
                            : ev.status === 'failed'
                            ? 'bg-red-100 text-red-700'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {ev.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{ev.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
