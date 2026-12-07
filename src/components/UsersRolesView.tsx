import React, { useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { History, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { BOOTSTRAPPED_OWNER_EMAIL, DEFAULT_ROLES } from '../data/menuSeed';
import { formatBrisbaneDateTime } from '../lib/calculations';
import { db } from '../lib/firebase';
import { cleanPayload, logAudit } from '../lib/firestoreOps';
import { UserAccount, UserRole } from '../types';

const ROLE_OPTIONS: Array<{ value: UserRole; label: string }> = [
  { value: 'owner', label: 'Owner / Administrator' },
  { value: 'manager', label: 'Manager' },
  { value: 'cashier', label: 'Cashier / POS Staff' },
  { value: 'kitchen', label: 'Kitchen Staff' },
  { value: 'driver', label: 'Delivery Driver' },
  { value: 'accounts', label: 'Accounts / Finance' },
  { value: 'customer', label: 'Customer' },
];

export function UsersRolesView() {
  const { users, auditLogs, userAccount, isOwner, isManagerOrOwner, environment, addToast } = useApp();
  const [activeTab, setActiveTab] = useState<'users' | 'matrix' | 'audit'>('users');
  const [inviteUid, setInviteUid] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('cashier');
  const [saving, setSaving] = useState(false);

  const handleUpdateUser = async (
    target: UserAccount,
    updates: { role?: UserRole; status?: UserAccount['status'] }
  ) => {
    if (!userAccount || !isManagerOrOwner) return;
    if (target.uid === userAccount.uid && updates.role && updates.role !== userAccount.role) {
      addToast('warning', 'You cannot demote your own active account.');
      return;
    }
    try {
      await updateDoc(doc(db, 'users', target.uid), {
        ...updates,
        updatedAt: serverTimestamp(),
      });

      // Keep /admins registry synchronized when Owner grants or revokes Owner/Manager privileges
      if (isOwner && updates.role) {
        if (updates.role === 'owner' || updates.role === 'manager') {
          await setDoc(doc(db, 'admins', target.uid), {
            uid: target.uid,
            email: target.email,
            role: updates.role,
            grantedBy: userAccount.uid,
            createdAt: serverTimestamp(),
          });
        } else if (target.uid !== userAccount.uid) {
          await deleteDoc(doc(db, 'admins', target.uid)).catch(() => {});
        }
      }

      // Auto-register driver profile if assigned driver role
      if (updates.role === 'driver') {
        await setDoc(
          doc(db, 'drivers', target.uid),
          cleanPayload({
            uid: target.uid,
            name: target.displayName,
            phone: target.phone || undefined,
            available: true,
            updatedAt: serverTimestamp(),
          }),
          { merge: true }
        );
      }

      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'USER_UPDATED',
        resourceType: 'users',
        resourceId: target.uid,
        details: `Updated ${target.email}: ${JSON.stringify(updates)}`,
        environment,
      });
      addToast('success', `Updated permissions for ${target.displayName}.`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to update user.');
    }
  };

  const handleCreateStaffRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userAccount || !isManagerOrOwner) return;
    const cleanUid = inviteUid.trim() || `invited_${Date.now()}`;
    if (!inviteEmail.trim() || !inviteName.trim()) {
      addToast('warning', 'Enter staff name and email address.');
      return;
    }
    setSaving(true);
    try {
      await setDoc(
        doc(db, 'users', cleanUid),
        cleanPayload({
          uid: cleanUid,
          email: inviteEmail.trim().toLowerCase(),
          displayName: inviteName.trim(),
          phone: invitePhone.trim() || undefined,
          role: inviteRole,
          status: inviteUid.trim() ? 'active' : 'invited',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      if (inviteRole === 'driver') {
        await setDoc(
          doc(db, 'drivers', cleanUid),
          cleanPayload({
            uid: cleanUid,
            name: inviteName.trim(),
            phone: invitePhone.trim() || undefined,
            available: true,
            updatedAt: serverTimestamp(),
          })
        );
      }
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'USER_INVITED',
        resourceType: 'users',
        resourceId: cleanUid,
        details: `Added ${inviteEmail.trim()} as ${inviteRole}`,
        environment,
      });
      setInviteUid('');
      setInviteEmail('');
      setInviteName('');
      setInvitePhone('');
      addToast(
        'success',
        'Staff record added. Tip: Have staff sign in with Google once, then promote their account row directly in the table.'
      );
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to add user.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white border border-slate-200 rounded-xl p-5">
        <div>
          <h1 className="text-xl font-bold text-navy-950 font-display">
            Users, Roles & Activity Audit Log
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Enforced server-side via Firebase Authentication and Firestore RBAC security rules. New sign-ins default to Customer until promoted here.
          </p>
        </div>
        <div className="flex gap-2">
          {[
            { id: 'users', label: `Accounts (${users.length})`, icon: Users },
            { id: 'matrix', label: 'Role Matrix', icon: ShieldCheck },
            { id: 'audit', label: `Audit Log (${auditLogs.length})`, icon: History },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id as typeof activeTab)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
                  activeTab === t.id
                    ? 'bg-navy-950 text-yolk-400'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {activeTab === 'users' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50 flex items-center justify-between">
              <h2 className="text-sm font-bold text-navy-950">Registered Accounts</h2>
              <span className="text-xs text-slate-500">
                Bootstrapped Owner: {BOOTSTRAPPED_OWNER_EMAIL}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">User</th>
                    <th className="px-4 py-3 text-left">Role</th>
                    <th className="px-4 py-3 text-left">Status</th>
                    <th className="px-4 py-3 text-left">Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                        No user accounts synced yet.
                      </td>
                    </tr>
                  ) : (
                    users.map((u) => (
                      <tr key={u.uid}>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-navy-950">{u.displayName}</div>
                          <div className="text-xs text-slate-500">{u.email}</div>
                          {u.phone && <div className="text-xs text-slate-400">{u.phone}</div>}
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={u.role}
                            disabled={u.uid === userAccount?.uid || (!isOwner && u.role === 'owner')}
                            onChange={(e) =>
                              handleUpdateUser(u, { role: e.target.value as UserRole })
                            }
                            className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg bg-white disabled:opacity-60"
                          >
                            {ROLE_OPTIONS.map((opt) => (
                              <option
                                key={opt.value}
                                value={opt.value}
                                disabled={opt.value === 'owner' && !isOwner}
                              >
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          <select
                            value={u.status}
                            disabled={u.uid === userAccount?.uid}
                            onChange={(e) =>
                              handleUpdateUser(u, {
                                status: e.target.value as UserAccount['status'],
                              })
                            }
                            className={`px-2.5 py-1.5 text-xs font-semibold border rounded-lg disabled:opacity-60 ${
                              u.status === 'active'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-red-50 border-red-200 text-red-700'
                            }`}
                          >
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="invited">Invited</option>
                          </select>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">
                          {u.createdAt ? formatBrisbaneDateTime(u.createdAt) : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <form
            onSubmit={handleCreateStaffRecord}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
          >
            <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-yolk-600" /> Add / Pre-Register Staff
            </h2>
            <p className="text-xs text-slate-500">
              Recommended workflow: Ask your team member to sign in with Google once (they start safely as Customer), then change their role in the table on the left.
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Email</label>
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Phone (optional)</label>
              <input
                type="text"
                value={invitePhone}
                onChange={(e) => setInvitePhone(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Role</label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {ROLE_OPTIONS.filter((r) => isOwner || r.value !== 'owner').map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Firebase UID (optional)
              </label>
              <input
                type="text"
                value={inviteUid}
                onChange={(e) => setInviteUid(e.target.value)}
                placeholder="Leave blank for invite record"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 bg-navy-950 text-yolk-400 font-semibold text-sm rounded-lg hover:bg-navy-900 disabled:opacity-50"
            >
              {saving ? 'Adding...' : 'Add Staff Record'}
            </button>
          </form>
        </div>
      )}

      {activeTab === 'matrix' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {DEFAULT_ROLES.map((r) => (
            <div key={r.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-navy-950">{r.name}</h3>
                <span className="text-xs font-mono uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                  {r.id}
                </span>
              </div>
              <p className="text-xs text-slate-500">{r.description}</p>
              <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-1.5">
                {r.permissions.map((perm) => (
                  <span
                    key={perm}
                    className="px-2 py-0.5 text-[11px] font-medium bg-cream-50 border border-slate-200 text-navy-950 rounded"
                  >
                    {perm}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
            <h2 className="text-sm font-bold text-navy-950">
              Immutable Activity Audit Log ({environment})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-left">Timestamp</th>
                  <th className="px-4 py-3 text-left">Actor</th>
                  <th className="px-4 py-3 text-left">Action</th>
                  <th className="px-4 py-3 text-left">Resource</th>
                  <th className="px-4 py-3 text-left">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      No audit events recorded yet.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {formatBrisbaneDateTime(log.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-semibold text-navy-950">{log.actorEmail || log.actorUid}</div>
                        <div className="text-[11px] uppercase text-slate-400">{log.actorRole}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-navy-950">
                        {log.action}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{log.resourceType}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">{log.details || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
