import React, { useState } from 'react';
import { Gift, Plus, Tag, Trash2, Users } from 'lucide-react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import { formatAUD, generateId } from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cleanPayload } from '../lib/firestoreOps';
import { Coupon, OrderSource } from '../types';

export const CustomersLoyaltyView: React.FC = () => {
  const { customers, coupons, isManagerOrOwner, addToast } = useApp();
  const [tab, setTab] = useState<'customers' | 'promotions'>('customers');

  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [type, setType] = useState<Coupon['type']>('percentage');
  const [value, setValue] = useState('10');
  const [minOrder, setMinOrder] = useState('20');
  const [channels, setChannels] = useState<OrderSource[]>(['website', 'pos']);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');

  const handleCreateCoupon = async () => {
    if (!code.trim() || !title.trim() || !isManagerOrOwner) return;
    const id = generateId('cpn');
    try {
      await setDoc(
        doc(db, 'coupons', id),
        cleanPayload({
          code: code.trim().toUpperCase(),
          title: title.trim(),
          type,
          value: parseFloat(value) || 0,
          minOrderAmount: parseFloat(minOrder) || 0,
          channels,
          active: true,
          startsAt: startsAt || undefined,
          endsAt: endsAt || undefined,
          usageCount: 0,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Promotion "${code.toUpperCase()}" created.`);
      setCode('');
      setTitle('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `coupons/${id}`);
    }
  };

  const toggleCoupon = async (c: Coupon) => {
    try {
      await updateDoc(doc(db, 'coupons', c.id), { active: !c.active, updatedAt: serverTimestamp() });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `coupons/${c.id}`);
    }
  };

  const removeCoupon = async (c: Coupon) => {
    try {
      await deleteDoc(doc(db, 'coupons', c.id));
      addToast('info', `Deleted coupon ${c.code}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `coupons/${c.id}`);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0B162C]">
            Customers, Loyalty &amp; Promotions
          </h1>
          <p className="text-sm text-slate-500">
            PII-protected customer profiles, consent tracking, loyalty points &amp; channel-restricted coupons
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-white p-1 border border-slate-200">
          <button
            type="button"
            onClick={() => setTab('customers')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold ${
              tab === 'customers' ? 'bg-[#0B162C] text-[#F5B700]' : 'text-slate-600'
            }`}
          >
            Customers ({customers.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('promotions')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold ${
              tab === 'promotions' ? 'bg-[#0B162C] text-[#F5B700]' : 'text-slate-600'
            }`}
          >
            Coupons &amp; Offers ({coupons.length})
          </button>
        </div>
      </div>

      {tab === 'customers' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F8F6F0] text-slate-600">
                  <th className="px-4 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 font-semibold">Contact</th>
                  <th className="px-4 py-3 font-semibold text-right">Orders</th>
                  <th className="px-4 py-3 font-semibold text-right">Total Spent</th>
                  <th className="px-4 py-3 font-semibold text-right">Loyalty Points</th>
                  <th className="px-4 py-3 font-semibold">Marketing Consent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-slate-500">
                      <Users className="h-8 w-8 mx-auto mb-2 text-slate-300" />
                      No customer profiles recorded yet. Profiles populate automatically when customers place orders.
                    </td>
                  </tr>
                ) : (
                  customers.map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-3 font-semibold text-slate-900">{c.name}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {c.phone || '—'} · {c.email || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono">{c.totalOrders ?? 0}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold">{formatAUD(c.totalSpent ?? 0)}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-[#0B162C]">
                        <Gift className="h-3.5 w-3.5 inline mr-1 text-[#F5B700]" />
                        {c.loyaltyPoints}
                      </td>
                      <td className="px-4 py-3">
                        <span className={c.marketingConsent ? 'text-emerald-700 font-semibold' : 'text-slate-400'}>
                          {c.marketingConsent ? 'Opted In' : 'No Consent'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'promotions' && (
        <div className="grid lg:grid-cols-12 gap-5">
          {isManagerOrOwner && (
            <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-xs">
              <h3 className="font-display text-base font-bold text-[#0B162C] flex items-center gap-2">
                <Tag className="h-4 w-4" /> Create Coupon / Promotion
              </h3>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Code (e.g. EGGTOWN10)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 uppercase font-mono"
              />
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Offer title (e.g. 10% Off First Online Order)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
              <select
                value={type}
                onChange={(e) => setType(e.target.value as Coupon['type'])}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              >
                <option value="percentage">Percentage Discount (%)</option>
                <option value="fixed">Fixed Discount ($ AUD)</option>
                <option value="free_delivery">Free Delivery Promotion</option>
                <option value="first_order">First-Order Discount (%)</option>
                <option value="meal_deal">Meal Deal ($ Off)</option>
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="0.5"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder="Value (% or $)"
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
                <input
                  type="number"
                  step="1"
                  value={minOrder}
                  onChange={(e) => setMinOrder(e.target.value)}
                  placeholder="Min order $"
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div className="space-y-1">
                <p className="font-semibold text-slate-600">Allowed Channels:</p>
                <div className="flex flex-wrap gap-2">
                  {(['website', 'pos', 'table_qr'] as const).map((ch) => (
                    <label key={ch} className="inline-flex items-center gap-1 uppercase text-[11px]">
                      <input
                        type="checkbox"
                        checked={channels.includes(ch)}
                        onChange={(e) =>
                          setChannels((prev) =>
                            e.target.checked ? [...prev, ch] : prev.filter((x) => x !== ch)
                          )
                        }
                      />
                      {ch}
                    </label>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-[11px]" />
                <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-[11px]" />
              </div>
              <button
                type="button"
                onClick={handleCreateCoupon}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0B162C] py-2.5 font-bold text-[#F5B700]"
              >
                <Plus className="h-4 w-4" /> Save Promotion
              </button>
            </div>
          )}

          <div className={`${isManagerOrOwner ? 'lg:col-span-8' : 'lg:col-span-12'} rounded-xl border border-slate-200 bg-white p-5 space-y-3`}>
            <h3 className="font-display text-base font-bold text-[#0B162C]">Active &amp; Scheduled Promotions</h3>
            {coupons.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">No coupons configured yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {coupons.map((c) => (
                  <div key={c.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-mono font-bold text-sm text-[#0B162C]">{c.code}</p>
                      <p className="text-slate-700">{c.title}</p>
                      <p className="text-[11px] text-slate-500">
                        {c.type.replace('_', ' ')} ({c.type === 'percentage' || c.type === 'first_order' ? `${c.value}%` : formatAUD(c.value)}) · Min {formatAUD(c.minOrderAmount)}
                      </p>
                    </div>
                    {isManagerOrOwner && (
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => toggleCoupon(c)}
                          className={`font-bold uppercase ${c.active ? 'text-emerald-700' : 'text-slate-400'}`}
                        >
                          {c.active ? 'Active' : 'Paused'}
                        </button>
                        <button type="button" onClick={() => removeCoupon(c)} className="text-slate-400 hover:text-red-600">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
