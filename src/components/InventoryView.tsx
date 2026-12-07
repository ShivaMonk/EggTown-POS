import React, { useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, Download, Package, Plus, Printer, Truck, X } from 'lucide-react';
import { doc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import { formatAUD, formatBrisbaneDateTime, generateId, roundMoney } from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cleanPayload } from '../lib/firestoreOps';
import {
  buildInventoryPrintHtml,
  downloadPdfDocument,
  generateInventoryReportPdf,
  printDocumentHtml,
} from '../lib/printPdfService';
import { Ingredient, RecipeIngredientLine } from '../types';

export const InventoryView: React.FC = () => {
  const {
    ingredients,
    recipes,
    inventoryTransactions,
    suppliers,
    products,
    publicSettings,
    privateSettings,
    userAccount,
    isManagerOrOwner,
    environment,
    addToast,
  } = useApp();

  const mergedPrintSettings = useMemo(
    () => ({
      ...publicSettings,
      printerConfig: privateSettings?.printerConfig ?? publicSettings.printerConfig,
    }),
    [publicSettings, privateSettings]
  );

  const handlePrintInventoryReport = async () => {
    const htmlBody = buildInventoryPrintHtml({
      ingredients,
      settings: mergedPrintSettings,
      environment,
      generatedBy: userAccount?.displayName || 'Staff',
    });
    const res = await printDocumentHtml({
      title: 'EggTown Inventory Stock Report',
      htmlBody,
      paperSize: 'a4',
      marginMm: 8,
      copies: 1,
    });
    addToast(res.ok ? 'success' : 'warning', res.message);
  };

  const handleDownloadInventoryPdf = async () => {
    try {
      const { doc: pdfDoc, filename } = await generateInventoryReportPdf({
        ingredients,
        transactions: inventoryTransactions,
        settings: mergedPrintSettings,
        environment,
        generatedBy: userAccount?.displayName || 'Staff',
      });
      const res = downloadPdfDocument(pdfDoc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate inventory PDF.');
    }
  };

  const [tab, setTab] = useState<'stock' | 'recipes' | 'history' | 'suppliers'>('stock');

  // New Ingredient Form
  const [showIngModal, setShowIngModal] = useState(false);
  const [ingForm, setIngForm] = useState({
    name: '',
    category: 'Dairy & Eggs',
    unit: 'unit',
    unitCost: '',
    currentStock: '',
    minStockLevel: '',
    supplierName: '',
    expiryDate: '',
    batchNumber: '',
  });

  // Stock Movement Modal (Receive / Wastage / Damaged / Expired / Stocktake / Adjustment)
  const [movingIng, setMovingIng] = useState<Ingredient | null>(null);
  const [moveType, setMoveType] = useState<'receive' | 'wastage' | 'damaged' | 'expired' | 'stocktake' | 'adjustment'>('receive');
  const [moveQty, setMoveQty] = useState('');
  const [moveUnitCost, setMoveUnitCost] = useState('');
  const [moveReason, setMoveReason] = useState('');

  // Recipe BOM Editor
  const [selectedProductId, setSelectedProductId] = useState(products[0]?.id || '');
  const [recipeLines, setRecipeLines] = useState<RecipeIngredientLine[]>([]);
  const [deductionStage, setDeductionStage] = useState<'accepted' | 'preparing' | 'ready'>('preparing');
  const [addLineIngId, setAddLineIngId] = useState('');
  const [addLineQty, setAddLineQty] = useState('');

  // Supplier Form
  const [supName, setSupName] = useState('');
  const [supContact, setSupContact] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supEmail, setSupEmail] = useState('');

  const handleAddIngredient = async () => {
    if (!ingForm.name.trim() || !isManagerOrOwner) return;
    const id = generateId('ing');
    try {
      await setDoc(
        doc(db, 'ingredients', id),
        cleanPayload({
          name: ingForm.name.trim(),
          category: ingForm.category,
          supplierName: ingForm.supplierName.trim() || undefined,
          unit: ingForm.unit,
          unitCost: roundMoney(parseFloat(ingForm.unitCost) || 0),
          currentStock: roundMoney(parseFloat(ingForm.currentStock) || 0),
          minStockLevel: roundMoney(parseFloat(ingForm.minStockLevel) || 0),
          expiryDate: ingForm.expiryDate || undefined,
          batchNumber: ingForm.batchNumber || undefined,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Added ingredient "${ingForm.name}".`);
      setShowIngModal(false);
      setIngForm({ name: '', category: 'Dairy & Eggs', unit: 'unit', unitCost: '', currentStock: '', minStockLevel: '', supplierName: '', expiryDate: '', batchNumber: '' });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `ingredients/${id}`);
    }
  };

  const handleStockMovement = async () => {
    if (!movingIng || !userAccount) return;
    const qtyVal = parseFloat(moveQty);
    if (!Number.isFinite(qtyVal)) return;

    const unitCost = parseFloat(moveUnitCost) || movingIng.unitCost;
    let delta = qtyVal;
    let nextStock = movingIng.currentStock;

    if (moveType === 'receive') {
      delta = Math.abs(qtyVal);
      nextStock = roundMoney(movingIng.currentStock + delta);
    } else if (['wastage', 'damaged', 'expired'].includes(moveType)) {
      delta = -Math.abs(qtyVal);
      nextStock = roundMoney(Math.max(0, movingIng.currentStock + delta));
    } else if (moveType === 'stocktake') {
      delta = roundMoney(qtyVal - movingIng.currentStock);
      nextStock = roundMoney(Math.max(0, qtyVal));
    } else {
      nextStock = roundMoney(Math.max(0, movingIng.currentStock + qtyVal));
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'ingredients', movingIng.id), {
      currentStock: nextStock,
      unitCost: moveType === 'receive' ? roundMoney(unitCost) : movingIng.unitCost,
      updatedAt: serverTimestamp(),
    });
    batch.set(
      doc(db, 'inventory_transactions', generateId('invtx')),
      cleanPayload({
        ingredientId: movingIng.id,
        ingredientName: movingIng.name,
        type: moveType,
        quantityDelta: roundMoney(delta),
        unitCost: roundMoney(unitCost),
        totalCost: roundMoney(Math.abs(delta) * unitCost),
        reason: moveReason.trim() || `${moveType} entry`,
        performedByUid: userAccount.uid,
        performedByName: userAccount.displayName,
        environment,
        createdAt: serverTimestamp(),
      })
    );

    try {
      await batch.commit();
      addToast('success', `Stock updated for ${movingIng.name} (New stock: ${nextStock} ${movingIng.unit}).`);
      setMovingIng(null);
      setMoveQty('');
      setMoveReason('');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `ingredients/${movingIng.id}`);
    }
  };

  const loadRecipeForProduct = (pid: string) => {
    setSelectedProductId(pid);
    const existing = recipes.find((r) => r.productId === pid);
    setRecipeLines(existing?.ingredients ?? []);
    setDeductionStage(existing?.deductionStage ?? 'preparing');
  };

  const handleSaveRecipe = async () => {
    const prod = products.find((p) => p.id === selectedProductId);
    if (!prod || !isManagerOrOwner) return;
    try {
      await setDoc(
        doc(db, 'recipes', prod.id),
        cleanPayload({
          productId: prod.id,
          productName: prod.name,
          ingredients: recipeLines,
          deductionStage,
          verifiedByAdmin: true,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Saved BOM recipe for ${prod.name}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `recipes/${prod.id}`);
    }
  };

  const handleAddSupplier = async () => {
    if (!supName.trim() || !isManagerOrOwner) return;
    const id = generateId('sup');
    try {
      await setDoc(
        doc(db, 'suppliers', id),
        cleanPayload({
          name: supName.trim(),
          contactName: supContact.trim() || undefined,
          phone: supPhone.trim() || undefined,
          email: supEmail.trim() || undefined,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Added supplier ${supName}.`);
      setSupName('');
      setSupContact('');
      setSupPhone('');
      setSupEmail('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `suppliers/${id}`);
    }
  };

  const selectedProduct = products.find((p) => p.id === selectedProductId);
  const currentRecipeCost = roundMoney(
    recipeLines.reduce((sum, line) => {
      const ing = ingredients.find((i) => i.id === line.ingredientId);
      return sum + (ing ? ing.unitCost * line.quantity : 0);
    }, 0)
  );
  const foodCostPct =
    selectedProduct && selectedProduct.price > 0
      ? roundMoney((currentRecipeCost / selectedProduct.price) * 100)
      : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0B162C]">
            Ingredient Inventory &amp; Recipe BOM
          </h1>
          <p className="text-sm text-slate-500">
            Admin-entered stock levels, unit costs, wastage tracking &amp; automated dish deductions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePrintInventoryReport}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-3.5 w-3.5" />
            Print Stock
          </button>
          <button
            type="button"
            onClick={handleDownloadInventoryPdf}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-3 py-1.5 text-xs font-bold text-[#F5B700] hover:bg-[#132347]"
          >
            <Download className="h-3.5 w-3.5" />
            Download PDF
          </button>

          <div className="flex items-center gap-1 rounded-lg bg-white p-1 border border-slate-200">
            {([
              ['stock', 'Ingredients'],
              ['recipes', 'Recipes & Food Cost'],
              ['history', 'Stock Ledger'],
              ['suppliers', 'Suppliers'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTab(key);
                  if (key === 'recipes' && selectedProductId) loadRecipeForProduct(selectedProductId);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  tab === key ? 'bg-[#0B162C] text-[#F5B700]' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* TAB 1: INGREDIENTS STOCK */}
      {tab === 'stock' && (
        <div className="space-y-4">
          {isManagerOrOwner && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowIngModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-4 py-2 text-xs font-bold text-[#F5B700]"
              >
                <Plus className="h-4 w-4" /> Add Ingredient (Eggs, Cheese, Butter, Packaging...)
              </button>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-[#F8F6F0] text-slate-600">
                    <th className="px-4 py-3 font-semibold">Ingredient</th>
                    <th className="px-4 py-3 font-semibold">Supplier / Batch</th>
                    <th className="px-4 py-3 font-semibold text-right">Unit Cost</th>
                    <th className="px-4 py-3 font-semibold text-right">Current Stock</th>
                    <th className="px-4 py-3 font-semibold text-right">Min Stock</th>
                    <th className="px-4 py-3 font-semibold">Expiry</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ingredients.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-12 text-center text-slate-500">
                        <Package className="h-8 w-8 mx-auto mb-2 text-slate-300" />
                        No ingredients entered yet. Add your actual eggs, cheese, butter, onions, spices, bread, rice, roti, and packaging stock.
                      </td>
                    </tr>
                  ) : (
                    ingredients.map((ing) => {
                      const low = ing.currentStock <= ing.minStockLevel;
                      return (
                        <tr key={ing.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-900">{ing.name}</p>
                            <p className="text-[11px] text-slate-400">{ing.category}</p>
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {ing.supplierName || '—'} {ing.batchNumber ? `· ${ing.batchNumber}` : ''}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            {formatAUD(ing.unitCost)} / {ing.unit}
                          </td>
                          <td className={`px-4 py-3 text-right font-mono font-bold tabular-nums ${low ? 'text-red-600' : 'text-emerald-700'}`}>
                            {low && <AlertTriangle className="h-3.5 w-3.5 inline mr-1" />}
                            {ing.currentStock} {ing.unit}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-slate-500">
                            {ing.minStockLevel} {ing.unit}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-500">{ing.expiryDate || '—'}</td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setMovingIng(ing);
                                setMoveUnitCost(String(ing.unitCost));
                              }}
                              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-[#0B162C] hover:bg-slate-100"
                            >
                              Receive / Adjust / Waste
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: RECIPES & BILL OF MATERIALS */}
      {tab === 'recipes' && (
        <div className="grid lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="font-display text-base font-bold text-[#0B162C] flex items-center gap-2">
              <BookOpen className="h-4 w-4" /> Select Dish to Define BOM
            </h3>
            <div className="max-h-[460px] overflow-y-auto divide-y divide-slate-100 text-xs">
              {products.map((p) => {
                const hasRecipe = recipes.some((r) => r.productId === p.id && r.ingredients.length > 0);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => loadRecipeForProduct(p.id)}
                    className={`w-full text-left px-3 py-2.5 flex items-center justify-between transition ${
                      selectedProductId === p.id ? 'bg-[#0B162C] text-white rounded-lg' : 'hover:bg-slate-50'
                    }`}
                  >
                    <span className="font-semibold">{p.name}</span>
                    <span className={`font-mono ${selectedProductId === p.id ? 'text-[#F5B700]' : hasRecipe ? 'text-emerald-700' : 'text-slate-400'}`}>
                      {hasRecipe ? 'BOM Set' : 'Not set'} · {formatAUD(p.price)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            {selectedProduct && (
              <>
                <div className="flex items-start justify-between border-b border-slate-200 pb-3">
                  <div>
                    <h3 className="font-display text-lg font-bold text-[#0B162C]">
                      Recipe BOM: {selectedProduct.name}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Selling Price: <strong className="font-mono">{formatAUD(selectedProduct.price)}</strong> · Ingredient Cost:{' '}
                      <strong className="font-mono">{formatAUD(currentRecipeCost)}</strong> · Gross Profit:{' '}
                      <strong className="font-mono text-emerald-700">{formatAUD(roundMoney(selectedProduct.price - currentRecipeCost))}</strong>{' '}
                      ({foodCostPct}% food cost)
                    </p>
                  </div>
                </div>

                <div className="grid sm:grid-cols-3 gap-2 text-xs">
                  <select
                    value={addLineIngId}
                    onChange={(e) => setAddLineIngId(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="">Choose ingredient...</option>
                    {ingredients.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name} ({i.unit})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    value={addLineQty}
                    onChange={(e) => setAddLineQty(e.target.value)}
                    placeholder="Qty per dish"
                    className="rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const ing = ingredients.find((i) => i.id === addLineIngId);
                      const qty = parseFloat(addLineQty);
                      if (!ing || !Number.isFinite(qty) || qty <= 0) return;
                      setRecipeLines((prev) => [
                        ...prev.filter((x) => x.ingredientId !== ing.id),
                        { ingredientId: ing.id, ingredientName: ing.name, quantity: qty, unit: ing.unit },
                      ]);
                      setAddLineQty('');
                    }}
                    className="rounded-lg bg-[#0B162C] px-3 py-2 font-bold text-[#F5B700]"
                  >
                    Add Ingredient
                  </button>
                </div>

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                  {recipeLines.length === 0 ? (
                    <p className="p-4 text-center text-slate-400">
                      No recipe ingredients assigned yet. Add ingredients above to enable automatic deduction and food cost calculation.
                    </p>
                  ) : (
                    recipeLines.map((line) => {
                      const ing = ingredients.find((i) => i.id === line.ingredientId);
                      return (
                        <div key={line.ingredientId} className="px-3.5 py-2.5 flex items-center justify-between">
                          <span className="font-semibold">{line.ingredientName}</span>
                          <div className="flex items-center gap-4 font-mono">
                            <span>{line.quantity} {line.unit}</span>
                            <span>{formatAUD(roundMoney((ing?.unitCost ?? 0) * line.quantity))}</span>
                            <button
                              type="button"
                              onClick={() => setRecipeLines((p) => p.filter((x) => x.ingredientId !== line.ingredientId))}
                              className="text-red-600 font-sans"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-700">Auto-Deduct Stock At Stage:</span>
                    <select
                      value={deductionStage}
                      onChange={(e) => setDeductionStage(e.target.value as 'accepted' | 'preparing' | 'ready')}
                      className="rounded-lg border border-slate-300 px-3 py-1.5"
                    >
                      <option value="accepted">Order Accepted</option>
                      <option value="preparing">Kitchen Preparing</option>
                      <option value="ready">Order Ready</option>
                    </select>
                  </div>

                  {isManagerOrOwner && (
                    <button
                      type="button"
                      onClick={handleSaveRecipe}
                      className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      Save Verified Recipe BOM
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: STOCK LEDGER / PURCHASE & WASTAGE HISTORY */}
      {tab === 'history' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F8F6F0] text-slate-600">
                  <th className="px-4 py-3 font-semibold">Date / Time</th>
                  <th className="px-4 py-3 font-semibold">Ingredient</th>
                  <th className="px-4 py-3 font-semibold">Type</th>
                  <th className="px-4 py-3 font-semibold text-right">Qty Change</th>
                  <th className="px-4 py-3 font-semibold text-right">Cost Value</th>
                  <th className="px-4 py-3 font-semibold">Reason / Staff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {inventoryTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      No stock transactions recorded in {environment}.
                    </td>
                  </tr>
                ) : (
                  inventoryTransactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-500">{formatBrisbaneDateTime(tx.createdAt)}</td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{tx.ingredientName}</td>
                      <td className="px-4 py-2.5 uppercase font-semibold text-slate-700">{tx.type.replace('_', ' ')}</td>
                      <td className={`px-4 py-2.5 text-right font-mono font-bold ${tx.quantityDelta >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                        {tx.quantityDelta > 0 ? `+${tx.quantityDelta}` : tx.quantityDelta}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono">{formatAUD(tx.totalCost)}</td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {tx.reason} · {tx.performedByName}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: SUPPLIERS */}
      {tab === 'suppliers' && (
        <div className="grid lg:grid-cols-12 gap-5">
          {isManagerOrOwner && (
            <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-xs">
              <h3 className="font-display text-base font-bold text-[#0B162C] flex items-center gap-2">
                <Truck className="h-4 w-4" /> Add Supplier
              </h3>
              <input type="text" value={supName} onChange={(e) => setSupName(e.target.value)} placeholder="Supplier company name *" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <input type="text" value={supContact} onChange={(e) => setSupContact(e.target.value)} placeholder="Contact person" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <input type="tel" value={supPhone} onChange={(e) => setSupPhone(e.target.value)} placeholder="Phone" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <input type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} placeholder="Email" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <button type="button" onClick={handleAddSupplier} className="w-full rounded-lg bg-[#0B162C] py-2.5 font-bold text-[#F5B700]">
                Save Supplier
              </button>
            </div>
          )}

          <div className={`${isManagerOrOwner ? 'lg:col-span-8' : 'lg:col-span-12'} rounded-xl border border-slate-200 bg-white p-5`}>
            <h3 className="font-display text-base font-bold text-[#0B162C] mb-3">Registered Suppliers ({suppliers.length})</h3>
            {suppliers.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">No suppliers added yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {suppliers.map((s) => (
                  <div key={s.id} className="py-3 flex items-center justify-between">
                    <div>
                      <p className="font-bold text-slate-900">{s.name}</p>
                      <p className="text-slate-500">{s.contactName || '—'}</p>
                    </div>
                    <div className="text-right text-slate-600 font-mono">
                      <p>{s.phone || '—'}</p>
                      <p>{s.email || ''}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* New Ingredient Modal */}
      {showIngModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-5 space-y-3 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#0B162C]">Add Ingredient</h3>
              <button type="button" onClick={() => setShowIngModal(false)}><X className="h-5 w-5" /></button>
            </div>
            <input type="text" value={ingForm.name} onChange={(e) => setIngForm({ ...ingForm, name: e.target.value })} placeholder="Ingredient name (e.g. Free-Range Eggs, Butter, Pav Bun)" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            <div className="grid grid-cols-2 gap-2">
              <input type="text" value={ingForm.category} onChange={(e) => setIngForm({ ...ingForm, category: e.target.value })} placeholder="Category" className="rounded-lg border border-slate-300 px-3 py-2" />
              <select value={ingForm.unit} onChange={(e) => setIngForm({ ...ingForm, unit: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2">
                <option value="unit">unit / pcs</option>
                <option value="kg">kg</option>
                <option value="g">g</option>
                <option value="L">L</option>
                <option value="mL">mL</option>
                <option value="pack">pack</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input type="number" step="0.01" value={ingForm.unitCost} onChange={(e) => setIngForm({ ...ingForm, unitCost: e.target.value })} placeholder="Unit Cost $" className="rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              <input type="number" step="0.1" value={ingForm.currentStock} onChange={(e) => setIngForm({ ...ingForm, currentStock: e.target.value })} placeholder="Current Stock" className="rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              <input type="number" step="0.1" value={ingForm.minStockLevel} onChange={(e) => setIngForm({ ...ingForm, minStockLevel: e.target.value })} placeholder="Min Alert" className="rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input type="text" value={ingForm.supplierName} onChange={(e) => setIngForm({ ...ingForm, supplierName: e.target.value })} placeholder="Supplier name" className="rounded-lg border border-slate-300 px-3 py-2" />
              <input type="text" value={ingForm.batchNumber} onChange={(e) => setIngForm({ ...ingForm, batchNumber: e.target.value })} placeholder="Batch #" className="rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <input type="date" value={ingForm.expiryDate} onChange={(e) => setIngForm({ ...ingForm, expiryDate: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowIngModal(false)} className="rounded-lg border px-4 py-2">Cancel</button>
              <button type="button" onClick={handleAddIngredient} className="rounded-lg bg-[#0B162C] px-4 py-2 font-bold text-[#F5B700]">Save Ingredient</button>
            </div>
          </div>
        </div>
      )}

      {/* Stock Receive / Waste / Stocktake Modal */}
      {movingIng && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-5 space-y-3 shadow-2xl text-xs">
            <h3 className="font-display text-lg font-bold text-[#0B162C]">
              Stock Movement · {movingIng.name} ({movingIng.currentStock} {movingIng.unit})
            </h3>
            <select value={moveType} onChange={(e) => setMoveType(e.target.value as typeof moveType)} className="w-full rounded-lg border border-slate-300 px-3 py-2">
              <option value="receive">Receive Stock Purchase (+)</option>
              <option value="wastage">Food Wastage (-)</option>
              <option value="damaged">Damaged Stock (-)</option>
              <option value="expired">Expired Stock (-)</option>
              <option value="stocktake">Physical Stocktake (Set Exact Count)</option>
              <option value="adjustment">Manual Adjustment (+/-)</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input type="number" step="0.01" value={moveQty} onChange={(e) => setMoveQty(e.target.value)} placeholder={moveType === 'stocktake' ? 'Counted total' : `Quantity (${movingIng.unit})`} className="rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              <input type="number" step="0.01" value={moveUnitCost} onChange={(e) => setMoveUnitCost(e.target.value)} placeholder="Unit cost ($)" className="rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <input type="text" value={moveReason} onChange={(e) => setMoveReason(e.target.value)} placeholder="Invoice # or wastage reason" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setMovingIng(null)} className="rounded-lg border px-4 py-2">Cancel</button>
              <button type="button" onClick={handleStockMovement} className="rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white">Record Movement</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
