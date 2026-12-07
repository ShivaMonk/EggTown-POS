import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Crop,
  Download,
  Edit3,
  Image as ImageIcon,
  Images,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { useApp } from '../contexts/AppContext';
import { DEFAULT_PRODUCT_IMAGE_MAP } from '../data/menuSeed';
import { downloadCSV, formatAUD, generateId, roundMoney } from '../lib/calculations';
import { db, handleFirestoreError, OperationType, storage } from '../lib/firebase';
import { cleanPayload } from '../lib/firestoreOps';
import { CropParams, cropAndOptimizeToWebP, OptimizedImageResult } from '../lib/imageOptimizer';
import { GstClassification, MenuProduct, SpiceLevel } from '../types';

interface BulkImageItem {
  id: string;
  file: File;
  previewUrl: string;
  matchedProductId: string;
  status: 'pending' | 'uploading' | 'done' | 'error';
  sizeKb?: number;
  errorMsg?: string;
}

function normalizeMatchText(str: string): string {
  return str
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function autoMatchProduct(filename: string, products: MenuProduct[]): string {
  const normFile = normalizeMatchText(filename);
  if (!normFile) return '';

  // 1. Exact ID or SKU match
  for (const p of products) {
    const normId = normalizeMatchText(p.id);
    const normSku = normalizeMatchText(p.sku || '');
    if (normFile === normId || (normSku && normFile === normSku)) {
      return p.id;
    }
  }
  // 2. Exact or partial dish name match
  for (const p of products) {
    const normName = normalizeMatchText(p.name);
    if (normFile === normName || normFile.includes(normName) || normName.includes(normFile)) {
      return p.id;
    }
  }
  // 3. Token overlap score
  const fileTokens = normFile.split(' ').filter((t) => t.length > 1);
  let bestId = '';
  let bestScore = 0;
  for (const p of products) {
    const nameTokens = normalizeMatchText(p.name).split(' ');
    const score = fileTokens.filter((t) => nameTokens.includes(t)).length;
    if (score > bestScore) {
      bestScore = score;
      bestId = p.id;
    }
  }
  return bestScore > 0 ? bestId : '';
}

export const MenuManagementView: React.FC = () => {
  const {
    categories,
    products,
    recipes,
    ingredients,
    isManagerOrOwner,
    isAccountsStaff,
    addToast,
    triggerCatalogSeed,
  } = useApp();

  const [catFilter, setCatFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<MenuProduct | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkPercent, setBulkPercent] = useState('');

  // Interactive 4:3 Crop & WebP Optimizer state (inside Edit Modal)
  const [cropSourceFile, setCropSourceFile] = useState<File | null>(null);
  const [cropParams, setCropParams] = useState<CropParams>({ zoom: 1, offsetX: 0, offsetY: 0 });
  const [cropResult, setCropResult] = useState<OptimizedImageResult | null>(null);
  const [uploadingImg, setUploadingImg] = useState(false);

  // Bulk Product Image Upload Modal state
  const [bulkImgModalOpen, setBulkImgModalOpen] = useState(false);
  const [bulkItems, setBulkItems] = useState<BulkImageItem[]>([]);
  const [bulkUploading, setBulkUploading] = useState(false);

  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const singlePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const bulkPhotoInputRef = useRef<HTMLInputElement | null>(null);

  // Re-generate 4:3 WebP crop preview whenever source file or crop sliders change
  useEffect(() => {
    if (!cropSourceFile) {
      setCropResult(null);
      return;
    }
    let cancelled = false;
    let activeUrl = '';
    const timer = setTimeout(async () => {
      try {
        const res = await cropAndOptimizeToWebP(cropSourceFile, cropParams, 1200, 900, 240);
        if (cancelled) {
          URL.revokeObjectURL(res.previewUrl);
          return;
        }
        activeUrl = res.previewUrl;
        setCropResult((prev) => {
          if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
          return res;
        });
      } catch {
        if (!cancelled) {
          addToast('error', 'Could not preview selected image.');
        }
      }
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [cropSourceFile, cropParams, addToast]);

  const closeEditor = () => {
    if (cropResult?.previewUrl) URL.revokeObjectURL(cropResult.previewUrl);
    setCropSourceFile(null);
    setCropResult(null);
    setCropParams({ zoom: 1, offsetX: 0, offsetY: 0 });
    setEditing(null);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (catFilter !== 'all' && p.categoryId !== catFilter) return false;
      if (q && !p.name.toLowerCase().includes(q) && !(p.sku || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, catFilter, search]);

  const imageStats = useMemo(() => {
    let approved = 0;
    let illustrative = 0;
    let missing = 0;
    for (const p of products) {
      if (!p.imageUrl) missing++;
      else if (p.imageApproved) approved++;
      else illustrative++;
    }
    return { approved, illustrative, missing };
  }, [products]);

  const getDishCost = (productId: string): number | null => {
    const recipe = recipes.find((r) => r.productId === productId);
    if (!recipe) return null;
    if (recipe.ingredients.length > 0) {
      return roundMoney(
        recipe.ingredients.reduce((acc, line) => {
          const ing = ingredients.find((i) => i.id === line.ingredientId);
          return acc + (ing ? ing.unitCost * line.quantity : 0);
        }, 0)
      );
    }
    return recipe.manualUnitCost ?? null;
  };

  const toggleAvailability = async (product: MenuProduct) => {
    try {
      await updateDoc(doc(db, 'menu_products', product.id), {
        available: !product.available,
        updatedAt: serverTimestamp(),
      });
      addToast('info', `${product.name} marked ${!product.available ? 'Available' : 'Sold Out'}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `menu_products/${product.id}`);
    }
  };

  const handleSaveProduct = async () => {
    if (!editing || !isManagerOrOwner) return;
    const cat = categories.find((c) => c.id === editing.categoryId) || categories[0];
    try {
      await setDoc(
        doc(db, 'menu_products', editing.id),
        cleanPayload({
          ...editing,
          categoryId: cat?.id || editing.categoryId,
          categoryName: cat?.name || editing.categoryName,
          price: roundMoney(Number(editing.price) || 0),
          prepTimeMins: Number(editing.prepTimeMins) || 12,
          imageUrl: editing.imageUrl ?? '',
          imageAlt: editing.imageAlt || `${editing.name} at The Egg Town Brisbane`,
          imageIllustrative: Boolean(editing.imageIllustrative),
          imageApproved: Boolean(editing.imageApproved),
          isHot: Boolean(editing.isHot),
          isNew: Boolean(editing.isNew),
          isBestseller: Boolean(editing.isBestseller),
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Saved "${editing.name}" to menu & synced with POS and online storefront.`);
      closeEditor();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `menu_products/${editing.id}`);
    }
  };

  const handleUploadCroppedPhoto = async () => {
    if (!editing || !cropResult) return;
    setUploadingImg(true);
    try {
      const ext = cropResult.mimeType === 'image/webp' ? 'webp' : 'jpg';
      const storageRef = ref(storage, `menu_products/${editing.id}_${Date.now()}.${ext}`);
      await uploadBytes(storageRef, cropResult.blob, {
        contentType: cropResult.mimeType,
        cacheControl: 'public, max-age=31536000',
      });
      const url = await getDownloadURL(storageRef);
      setEditing((prev) =>
        prev
          ? {
              ...prev,
              imageUrl: url,
              imageAlt: prev.imageAlt || `${prev.name} at The Egg Town Brisbane`,
              imageIllustrative: false,
              imageApproved: true,
            }
          : null
      );
      setCropSourceFile(null);
      setCropResult(null);
      addToast(
        'success',
        `Uploaded optimized ${cropResult.width}×${cropResult.height} WebP (${cropResult.sizeKb} KB) to Firebase Storage.`
      );
    } catch {
      addToast(
        'error',
        'Firebase Cloud Storage upload failed. Check Storage permissions or paste a hosted HTTPS image URL.'
      );
    } finally {
      setUploadingImg(false);
    }
  };

  const handleRemovePhoto = () => {
    if (!editing) return;
    setCropSourceFile(null);
    setCropResult(null);
    setEditing({
      ...editing,
      imageUrl: '',
      imageIllustrative: false,
      imageApproved: false,
    });
    addToast('info', 'Photo cleared. Click Save Menu Item to apply.');
  };

  const handleRestoreIllustrative = () => {
    if (!editing) return;
    const def = DEFAULT_PRODUCT_IMAGE_MAP[editing.id];
    if (!def) {
      addToast('warning', 'No bundled illustrative photo exists for this custom product. Please upload a photo.');
      return;
    }
    setCropSourceFile(null);
    setCropResult(null);
    setEditing({
      ...editing,
      imageUrl: def.imageUrl,
      imageAlt: def.imageAlt,
      imageIllustrative: true,
      imageApproved: false,
    });
    addToast('success', 'Illustrative Surti food photograph restored.');
  };

  const handleBulkFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next: BulkImageItem[] = Array.from(files).map((file) => ({
      id: generateId('bulkimg'),
      file,
      previewUrl: URL.createObjectURL(file),
      matchedProductId: autoMatchProduct(file.name, products),
      status: 'pending',
    }));
    setBulkItems((prev) => [...prev, ...next]);
  };

  const closeBulkModal = () => {
    for (const item of bulkItems) {
      URL.revokeObjectURL(item.previewUrl);
    }
    setBulkItems([]);
    setBulkImgModalOpen(false);
  };

  const handleRunBulkUpload = async () => {
    const ready = bulkItems.filter((i) => i.matchedProductId && i.status !== 'done');
    if (ready.length === 0 || !isManagerOrOwner) {
      addToast('warning', 'Match at least one image to a menu product first.');
      return;
    }
    setBulkUploading(true);
    let successCount = 0;

    for (const item of ready) {
      setBulkItems((prev) =>
        prev.map((x) => (x.id === item.id ? { ...x, status: 'uploading', errorMsg: undefined } : x))
      );
      try {
        const optimized = await cropAndOptimizeToWebP(
          item.file,
          { zoom: 1, offsetX: 0, offsetY: 0 },
          1200,
          900,
          240
        );
        URL.revokeObjectURL(optimized.previewUrl);
        const ext = optimized.mimeType === 'image/webp' ? 'webp' : 'jpg';
        const storageRef = ref(storage, `menu_products/${item.matchedProductId}_${Date.now()}.${ext}`);
        await uploadBytes(storageRef, optimized.blob, {
          contentType: optimized.mimeType,
          cacheControl: 'public, max-age=31536000',
        });
        const downloadUrl = await getDownloadURL(storageRef);
        const prod = products.find((p) => p.id === item.matchedProductId);
        await updateDoc(doc(db, 'menu_products', item.matchedProductId), {
          imageUrl: downloadUrl,
          imageAlt: prod ? `${prod.name} at The Egg Town Brisbane` : 'Menu dish photo',
          imageIllustrative: false,
          imageApproved: true,
          updatedAt: serverTimestamp(),
        });

        setBulkItems((prev) =>
          prev.map((x) =>
            x.id === item.id ? { ...x, status: 'done', sizeKb: optimized.sizeKb } : x
          )
        );
        successCount++;
      } catch (err) {
        setBulkItems((prev) =>
          prev.map((x) =>
            x.id === item.id
              ? {
                  ...x,
                  status: 'error',
                  errorMsg: err instanceof Error ? err.message : 'Upload failed',
                }
              : x
          )
        );
      }
    }

    setBulkUploading(false);
    if (successCount > 0) {
      addToast('success', `Uploaded & optimized ${successCount} product photos to WebP (1200×900).`);
    }
  };

  const handleBulkAvailability = async (available: boolean) => {
    if (selectedIds.length === 0 || !isManagerOrOwner) return;
    const batch = writeBatch(db);
    for (const id of selectedIds) {
      batch.update(doc(db, 'menu_products', id), { available, updatedAt: serverTimestamp() });
    }
    try {
      await batch.commit();
      addToast('success', `Updated ${selectedIds.length} products to ${available ? 'Available' : 'Sold Out'}.`);
      setSelectedIds([]);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'menu_products');
    }
  };

  const handleBulkApprovePhotos = async () => {
    if (selectedIds.length === 0 || !isManagerOrOwner) return;
    const batch = writeBatch(db);
    for (const id of selectedIds) {
      batch.update(doc(db, 'menu_products', id), {
        imageApproved: true,
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
      addToast('success', `Approved photos for ${selectedIds.length} menu items.`);
      setSelectedIds([]);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'menu_products');
    }
  };

  const handleBulkPriceAdjust = async () => {
    const pct = parseFloat(bulkPercent);
    if (!Number.isFinite(pct) || pct === 0 || selectedIds.length === 0 || !isManagerOrOwner) return;
    const batch = writeBatch(db);
    for (const id of selectedIds) {
      const prod = products.find((p) => p.id === id);
      if (!prod) continue;
      const nextPrice = roundMoney(Math.max(0.5, prod.price * (1 + pct / 100)));
      batch.update(doc(db, 'menu_products', id), { price: nextPrice, updatedAt: serverTimestamp() });
    }
    try {
      await batch.commit();
      addToast('success', `Adjusted prices by ${pct > 0 ? '+' : ''}${pct}% for ${selectedIds.length} items.`);
      setBulkPercent('');
      setSelectedIds([]);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'menu_products');
    }
  };

  const handleExportCSV = () => {
    const headers = [
      'id',
      'sku',
      'name',
      'categoryName',
      'price',
      'prepTimeMins',
      'spiceLevel',
      'gstClassification',
      'available',
      'allergens',
      'allergensVerified',
      'description',
      'imageUrl',
      'imageAlt',
    ];
    const rows = products.map((p) => [
      p.id,
      p.sku || '',
      p.name,
      p.categoryName,
      p.price,
      p.prepTimeMins ?? 12,
      p.spiceLevel ?? 'none',
      p.gstClassification,
      p.available,
      p.allergens || '',
      Boolean(p.allergensVerified),
      p.description || '',
      p.imageUrl || '',
      p.imageAlt || '',
    ]);
    downloadCSV('eggtown-brisbane-menu.csv', headers, rows);
  };

  const handleImportCSV = async (file: File) => {
    if (!isManagerOrOwner) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) {
      addToast('error', 'CSV file has no data rows.');
      return;
    }
    const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
    const batch = writeBatch(db);
    let count = 0;
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      const row = Object.fromEntries(headers.map((h, idx) => [h, cols[idx] ?? '']));
      if (!row.name) continue;
      const id = row.id && /^[a-zA-Z0-9_-]+$/.test(row.id) ? row.id : generateId('prod');
      const cat =
        categories.find((c) => c.name.toLowerCase() === (row.categoryName || '').toLowerCase()) ||
        categories[0];
      batch.set(
        doc(db, 'menu_products', id),
        cleanPayload({
          id,
          sku: row.sku || `ET-${i}`,
          name: row.name,
          categoryId: cat?.id || 'cat_starter',
          categoryName: cat?.name || row.categoryName || 'STARTER',
          price: roundMoney(parseFloat(row.price) || 0),
          prepTimeMins: parseInt(row.prepTimeMins, 10) || 12,
          spiceLevel: (['none', 'mild', 'medium', 'hot'].includes(row.spiceLevel)
            ? row.spiceLevel
            : 'none') as SpiceLevel,
          gstClassification: (['gst_inclusive', 'gst_free', 'input_taxed'].includes(row.gstClassification)
            ? row.gstClassification
            : 'gst_inclusive') as GstClassification,
          available: row.available !== 'false',
          allergens: row.allergens || '',
          allergensVerified: row.allergensVerified === 'true',
          description: row.description || '',
          imageUrl: row.imageUrl || DEFAULT_PRODUCT_IMAGE_MAP[id]?.imageUrl || '',
          imageAlt: row.imageAlt || DEFAULT_PRODUCT_IMAGE_MAP[id]?.imageAlt || `${row.name} at The Egg Town Brisbane`,
          sortOrder: products.length + i,
          updatedAt: serverTimestamp(),
        })
      );
      count++;
    }
    try {
      await batch.commit();
      addToast('success', `Imported ${count} menu items from CSV.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'menu_products');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0D1729]">
            Menu Management ({products.length} Items)
          </h1>
          <p className="text-sm text-slate-500">
            The Egg Town Brisbane official AUD menu · {imageStats.approved} approved photos ·{' '}
            {imageStats.illustrative} illustrative · {imageStats.missing} without photo
          </p>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={triggerCatalogSeed}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2.5 sm:py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Sync 38 Items</span>
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          {isManagerOrOwner && (
            <>
              <button
                type="button"
                onClick={() => setBulkImgModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#0D1729]/25 bg-[#FFF8EC] px-3.5 py-2 text-xs font-bold text-[#0D1729] hover:bg-[#FFC107]/30 transition"
              >
                <Images className="h-3.5 w-3.5" />
                Bulk Upload Photos
              </button>
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleImportCSV(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Upload className="h-3.5 w-3.5" />
                Import CSV
              </button>
              <button
                type="button"
                onClick={() =>
                  setEditing({
                    id: generateId('prod'),
                    sku: `ET-NEW-${products.length + 1}`,
                    name: '',
                    categoryId: categories[0]?.id || 'cat_starter',
                    categoryName: categories[0]?.name || 'STARTER',
                    price: 12.99,
                    prepTimeMins: 12,
                    spiceLevel: 'medium',
                    supportsSpiceSelection: true,
                    allergens: '',
                    allergensVerified: false,
                    gstClassification: 'gst_inclusive',
                    available: true,
                    imageUrl: '',
                    imageAlt: '',
                    imageIllustrative: false,
                    imageApproved: false,
                    sortOrder: products.length + 1,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D1729] px-4 py-2 text-xs font-bold text-[#FFC107] hover:bg-[#162544]"
              >
                <Plus className="h-4 w-4" />
                Add Product
              </button>
            </>
          )}
        </div>
      </div>

      {/* Filters + Bulk Edit Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative min-w-[200px] flex-1 max-w-sm">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search product name or SKU..."
              className="w-full rounded-lg border border-slate-200 pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium"
          >
            <option value="all">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {isManagerOrOwner && selectedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs bg-[#FFF8EC] px-3 py-1.5 rounded-lg border border-slate-200">
            <span className="font-bold text-[#0D1729]">{selectedIds.length} selected:</span>
            <button
              type="button"
              onClick={() => handleBulkAvailability(true)}
              className="rounded bg-emerald-600 px-2.5 py-1 text-white font-semibold"
            >
              Set Available
            </button>
            <button
              type="button"
              onClick={() => handleBulkAvailability(false)}
              className="rounded bg-red-600 px-2.5 py-1 text-white font-semibold"
            >
              Mark Sold Out
            </button>
            <button
              type="button"
              onClick={handleBulkApprovePhotos}
              className="rounded bg-[#FFC107] px-2.5 py-1 text-[#0D1729] font-bold"
            >
              Approve Photos
            </button>
            <input
              type="number"
              step="1"
              value={bulkPercent}
              onChange={(e) => setBulkPercent(e.target.value)}
              placeholder="% price"
              className="w-20 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
            />
            <button
              type="button"
              onClick={handleBulkPriceAdjust}
              className="rounded bg-[#0D1729] px-2.5 py-1 text-[#FFC107] font-semibold"
            >
              Apply %
            </button>
          </div>
        )}
      </div>

      {/* Products List: Touch Cards on Mobile (< md), Full Table on Desktop (md+) */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {/* Mobile Product Cards (< md) */}
        <div className="md:hidden divide-y divide-slate-100">
          {filtered.map((p) => (
            <div key={p.id} className="p-3.5 flex items-start gap-3">
              <button
                type="button"
                onClick={() => isManagerOrOwner && setEditing(p)}
                className="relative h-16 w-20 rounded-xl overflow-hidden border border-slate-200 bg-[#FFF8EC] shrink-0 flex items-center justify-center"
                title={isManagerOrOwner ? 'Tap to edit dish & photo' : p.name}
              >
                {p.imageUrl ? (
                  <img
                    src={p.imageUrl}
                    alt={p.imageAlt || p.name}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-5 w-5 text-slate-400" />
                )}
              </button>

              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-sm text-[#0D1729] leading-snug">
                      {p.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {p.categoryName} · {p.prepTimeMins ?? 12}m
                    </p>
                  </div>
                  <span className="font-mono text-sm font-extrabold text-[#0D1729] tabular-nums shrink-0">
                    {formatAUD(p.price)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => toggleAvailability(p)}
                    className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold border transition ${
                      p.available
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                  >
                    {p.available ? 'Available' : 'Sold Out'}
                  </button>

                  {isManagerOrOwner && (
                    <button
                      type="button"
                      onClick={() => setEditing(p)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D1729] px-3 py-1.5 text-[11px] font-bold text-[#FFC107]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit &amp; Photo
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop Table (md+) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-[#FFF8EC] text-slate-600">
                {isManagerOrOwner && (
                  <th className="px-3 py-3 w-8">
                    <input
                      type="checkbox"
                      checked={selectedIds.length === filtered.length && filtered.length > 0}
                      onChange={(e) =>
                        setSelectedIds(e.target.checked ? filtered.map((p) => p.id) : [])
                      }
                    />
                  </th>
                )}
                <th className="px-3 py-3 font-semibold w-28">Photo</th>
                <th className="px-3 py-3 font-semibold">SKU / Product</th>
                <th className="px-3 py-3 font-semibold">Category</th>
                <th className="px-3 py-3 font-semibold text-right">Price (AUD)</th>
                {isAccountsStaff && <th className="px-3 py-3 font-semibold text-right">BOM Cost</th>}
                <th className="px-3 py-3 font-semibold">GST Class</th>
                <th className="px-3 py-3 font-semibold">Allergens</th>
                <th className="px-3 py-3 font-semibold">Status</th>
                {isManagerOrOwner && <th className="px-3 py-3 font-semibold text-right">Edit</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((p) => {
                const cost = isAccountsStaff ? getDishCost(p.id) : null;
                return (
                  <tr key={p.id} className="hover:bg-slate-50">
                    {isManagerOrOwner && (
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(p.id)}
                          onChange={(e) =>
                            setSelectedIds((prev) =>
                              e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                            )
                          }
                        />
                      </td>
                    )}
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => isManagerOrOwner && setEditing(p)}
                          className="relative h-12 w-16 rounded-lg overflow-hidden border border-slate-200 bg-[#FFF8EC] shrink-0 flex items-center justify-center group"
                          title={isManagerOrOwner ? 'Click to manage food photograph' : p.name}
                        >
                          {p.imageUrl ? (
                            <img
                              src={p.imageUrl}
                              alt={p.imageAlt || p.name}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <ImageIcon className="h-4 w-4 text-slate-400" />
                          )}
                        </button>
                        <div className="text-[10px] leading-tight">
                          {!p.imageUrl ? (
                            <span className="font-semibold text-red-600">No Photo</span>
                          ) : p.imageApproved ? (
                            <span className="font-semibold text-emerald-700">Approved</span>
                          ) : (
                            <span className="font-semibold text-amber-700">Illustrative</span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-slate-900">
                        {p.name}
                        {p.isBestseller && (
                          <span className="ml-1.5 rounded bg-[#FFC107] px-1.5 py-0.5 text-[9px] font-extrabold text-[#0D1729]">
                            POPULAR
                          </span>
                        )}
                        {p.isNew && (
                          <span className="ml-1 rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                            NEW
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] font-mono text-slate-400">
                        {p.sku || p.id} · {p.prepTimeMins ?? 12} min
                      </p>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{p.categoryName}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-[#0D1729]">
                      {formatAUD(p.price)}
                    </td>
                    {isAccountsStaff && (
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {cost !== null ? formatAUD(cost) : <span className="text-slate-400">Unset</span>}
                      </td>
                    )}
                    <td className="px-3 py-2.5 text-slate-600 uppercase text-[11px]">
                      {p.gstClassification.replace('_', ' ')}
                    </td>
                    <td className="px-3 py-2.5">
                      {p.allergensVerified ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {p.allergens || 'Verified: None listed'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Unverified
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => toggleAvailability(p)}
                        className={`font-semibold text-[11px] uppercase ${
                          p.available ? 'text-emerald-700 hover:underline' : 'text-red-600 hover:underline'
                        }`}
                      >
                        {p.available ? 'Available' : 'Sold Out'}
                      </button>
                    </td>
                    {isManagerOrOwner && (
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => setEditing(p)}
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Product Editor & Food Image Manager Modal */}
      {editing && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden max-h-[92dvh] flex flex-col pb-safe">
            <div className="flex items-center justify-between bg-[#0D1729] px-4 sm:px-5 py-3.5 sm:py-4 text-white shrink-0">
              <div className="min-w-0 pr-2">
                <h3 className="font-display text-base sm:text-lg font-bold truncate">
                  {editing.name ? `Edit: ${editing.name}` : 'New Menu Product'}
                </h3>
                <p className="text-[11px] text-[#FFC107] truncate">
                  Syncs instantly to Website &amp; Counter POS
                </p>
              </div>
              <button type="button" onClick={closeEditor} className="p-2 rounded-lg hover:bg-white/10 shrink-0">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-5 flex-1 overflow-y-auto ios-scroll text-xs">
              {/* Food Image Management Panel */}
              <div className="rounded-xl border border-[#0D1729]/15 bg-[#FFF8EC] p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-display text-sm font-bold text-[#0D1729] flex items-center gap-1.5">
                      <Crop className="h-4 w-4 text-amber-700" />
                      Food Photograph &amp; 4:3 WebP Optimizer
                    </h4>
                    <p className="text-[11px] text-slate-600">
                      Auto-crops to 4:3 (1200×900 px) and compresses to ~100–240 KB WebP before uploading
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      ref={singlePhotoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) {
                          setCropSourceFile(f);
                          setCropParams({ zoom: 1, offsetX: 0, offsetY: 0 });
                        }
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => singlePhotoInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D1729] px-3 py-1.5 text-xs font-bold text-[#FFC107] hover:bg-[#17284a]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {editing.imageUrl ? 'Replace Photo' : 'Upload Photo'}
                    </button>
                    {DEFAULT_PRODUCT_IMAGE_MAP[editing.id] && (
                      <button
                        type="button"
                        onClick={handleRestoreIllustrative}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        title="Use bundled illustrative Surti food photograph"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                        Use Illustrative Photo
                      </button>
                    )}
                    {editing.imageUrl && (
                      <button
                        type="button"
                        onClick={handleRemovePhoto}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {/* Interactive 4:3 Crop & Preview Workspace when a new file is chosen */}
                {cropSourceFile && cropResult ? (
                  <div className="grid sm:grid-cols-12 gap-4 rounded-xl border border-amber-300 bg-white p-3.5">
                    <div className="sm:col-span-6 space-y-2">
                      <div className="aspect-[4/3] w-full rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
                        <img
                          src={cropResult.previewUrl}
                          alt="4:3 cropped WebP preview"
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <p className="text-[11px] font-mono text-emerald-700 font-semibold tabular-nums">
                        Ready: {cropResult.width}×{cropResult.height} px · {cropResult.sizeKb} KB WebP
                      </p>
                    </div>

                    <div className="sm:col-span-6 flex flex-col justify-between space-y-3">
                      <div className="space-y-2.5">
                        <p className="font-bold text-[#0D1729]">Crop &amp; Frame (4:3 Ratio)</p>
                        <label className="block">
                          <span className="flex justify-between text-[11px] text-slate-600 mb-1">
                            <span>Zoom</span>
                            <span className="font-mono">{cropParams.zoom.toFixed(2)}×</span>
                          </span>
                          <input
                            type="range"
                            min="1"
                            max="2.5"
                            step="0.05"
                            value={cropParams.zoom}
                            onChange={(e) =>
                              setCropParams((p) => ({ ...p, zoom: parseFloat(e.target.value) }))
                            }
                            className="w-full accent-[#0D1729]"
                          />
                        </label>
                        <label className="block">
                          <span className="flex justify-between text-[11px] text-slate-600 mb-1">
                            <span>Horizontal Pan</span>
                            <span className="font-mono">{Math.round(cropParams.offsetX * 100)}%</span>
                          </span>
                          <input
                            type="range"
                            min="-1"
                            max="1"
                            step="0.05"
                            value={cropParams.offsetX}
                            onChange={(e) =>
                              setCropParams((p) => ({ ...p, offsetX: parseFloat(e.target.value) }))
                            }
                            className="w-full accent-[#0D1729]"
                          />
                        </label>
                        <label className="block">
                          <span className="flex justify-between text-[11px] text-slate-600 mb-1">
                            <span>Vertical Pan</span>
                            <span className="font-mono">{Math.round(cropParams.offsetY * 100)}%</span>
                          </span>
                          <input
                            type="range"
                            min="-1"
                            max="1"
                            step="0.05"
                            value={cropParams.offsetY}
                            onChange={(e) =>
                              setCropParams((p) => ({ ...p, offsetY: parseFloat(e.target.value) }))
                            }
                            className="w-full accent-[#0D1729]"
                          />
                        </label>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setCropParams({ zoom: 1, offsetX: 0, offsetY: 0 })}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> Reset
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCropSourceFile(null);
                            setCropResult(null);
                          }}
                          className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={uploadingImg}
                          onClick={handleUploadCroppedPhoto}
                          className="flex-1 rounded-lg bg-[#FFC107] px-3 py-2 text-xs font-extrabold text-[#0D1729] hover:bg-[#FFD13B] disabled:opacity-50"
                        >
                          {uploadingImg ? 'Uploading...' : 'Save Cropped WebP'}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid sm:grid-cols-12 gap-4 items-center">
                    <div className="sm:col-span-5">
                      <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden border border-slate-200 bg-white flex items-center justify-center">
                        {editing.imageUrl ? (
                          <>
                            <img
                              src={editing.imageUrl}
                              alt={editing.imageAlt || editing.name}
                              className="h-full w-full object-cover"
                            />
                            <span
                              className={`absolute bottom-2 right-2 rounded px-2 py-0.5 text-[10px] font-bold ${
                                editing.imageApproved
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-[#0D1729]/80 text-[#FFC107]'
                              }`}
                            >
                              {editing.imageApproved ? 'Owner Approved' : 'Illustrative Image'}
                            </span>
                          </>
                        ) : (
                          <div className="text-center text-slate-400 space-y-1 p-4">
                            <ImageIcon className="h-7 w-7 mx-auto opacity-50" />
                            <p className="text-[11px] font-medium">No photo selected</p>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="sm:col-span-7 space-y-2.5">
                      <div>
                        <label className="font-semibold text-slate-700 block mb-1">
                          Image URL (Cloud Storage or Hosted HTTPS)
                        </label>
                        <input
                          type="url"
                          value={editing.imageUrl || ''}
                          onChange={(e) =>
                            setEditing({
                              ...editing,
                              imageUrl: e.target.value,
                              imageIllustrative: e.target.value.startsWith('/images/menu/')
                                ? editing.imageIllustrative
                                : false,
                            })
                          }
                          placeholder="/images/menu/prod_01.webp or https://..."
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                        />
                      </div>

                      <div>
                        <label className="font-semibold text-slate-700 block mb-1">
                          Image Alt Text (Accessibility &amp; SEO)
                        </label>
                        <input
                          type="text"
                          value={editing.imageAlt || ''}
                          onChange={(e) => setEditing({ ...editing, imageAlt: e.target.value })}
                          placeholder={`${editing.name || 'Dish'} served at The Egg Town Brisbane`}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                        />
                      </div>

                      {editing.imageUrl && (
                        <label className="flex items-center gap-2 text-xs font-semibold text-[#0D1729] pt-0.5">
                          <input
                            type="checkbox"
                            checked={Boolean(editing.imageApproved)}
                            onChange={(e) =>
                              setEditing({ ...editing, imageApproved: e.target.checked })
                            }
                          />
                          Owner approved photo (removes &ldquo;Illustrative image&rdquo; label on storefront)
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Core Details */}
              <div className="grid sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="font-semibold text-slate-700 block mb-1">Product Name</label>
                  <input
                    type="text"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">SKU / Product ID</label>
                  <input
                    type="text"
                    value={editing.sku || ''}
                    onChange={(e) => setEditing({ ...editing, sku: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Category</label>
                  <select
                    value={editing.categoryId}
                    onChange={(e) => {
                      const c = categories.find((x) => x.id === e.target.value);
                      setEditing({
                        ...editing,
                        categoryId: e.target.value,
                        categoryName: c?.name || editing.categoryName,
                      });
                    }}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Base Selling Price (AUD)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={editing.price}
                    onChange={(e) => setEditing({ ...editing, price: parseFloat(e.target.value) || 0 })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Prep Time (mins)</label>
                  <input
                    type="number"
                    value={editing.prepTimeMins ?? 12}
                    onChange={(e) =>
                      setEditing({ ...editing, prepTimeMins: parseInt(e.target.value, 10) || 10 })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              {/* Editable Description & Storefront Badges */}
              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  Short Dish Description (Optional — Shown on Online Menu Card)
                </label>
                <textarea
                  rows={2}
                  value={editing.description || ''}
                  onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="Optional administrator-written description..."
                />
              </div>

              <div className="flex flex-wrap items-center gap-5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                <span className="font-bold text-slate-700">Card Badges:</span>
                <label className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={Boolean(editing.isHot)}
                    onChange={(e) => setEditing({ ...editing, isHot: e.target.checked })}
                  />
                  Hot / Spicy
                </label>
                <label className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={Boolean(editing.isBestseller)}
                    onChange={(e) => setEditing({ ...editing, isBestseller: e.target.checked })}
                  />
                  Bestseller
                </label>
                <label className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={Boolean(editing.isNew)}
                    onChange={(e) => setEditing({ ...editing, isNew: e.target.checked })}
                  />
                  New Item
                </label>
              </div>

              {/* Channel-specific pricing */}
              <div className="rounded-lg border border-slate-200 bg-[#FFF8EC] p-3.5 space-y-2">
                <p className="font-bold text-[#0D1729]">Channel-Specific Pricing (Optional Overrides, AUD)</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(['pos', 'website', 'ubereats', 'doordash'] as const).map((ch) => (
                    <div key={ch}>
                      <label className="uppercase text-[10px] font-semibold text-slate-500 block mb-0.5">
                        {ch}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={editing.channelPrices?.[ch] ?? ''}
                        onChange={(e) => {
                          const val = e.target.value ? parseFloat(e.target.value) : undefined;
                          setEditing({
                            ...editing,
                            channelPrices: { ...editing.channelPrices, [ch]: val },
                          });
                        }}
                        placeholder={editing.price.toFixed(2)}
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Spice Level</label>
                  <select
                    value={editing.spiceLevel || 'none'}
                    onChange={(e) => setEditing({ ...editing, spiceLevel: e.target.value as SpiceLevel })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="none">None</option>
                    <option value="mild">Mild</option>
                    <option value="medium">Medium</option>
                    <option value="hot">Hot</option>
                  </select>
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    Australian GST Classification
                  </label>
                  <select
                    value={editing.gstClassification}
                    onChange={(e) =>
                      setEditing({ ...editing, gstClassification: e.target.value as GstClassification })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="gst_inclusive">GST Inclusive (10% · Taxable ÷ 11)</option>
                    <option value="gst_free">GST Free</option>
                    <option value="input_taxed">Input Taxed</option>
                  </select>
                </div>
              </div>

              {/* Admin-Confirmed Allergens */}
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 space-y-2">
                <label className="font-bold text-amber-950 block">
                  Allergen Information (Administrator Entry Only — Never Auto-Invented)
                </label>
                <input
                  type="text"
                  value={editing.allergens || ''}
                  onChange={(e) => setEditing({ ...editing, allergens: e.target.value })}
                  placeholder="e.g. Eggs, Dairy, Gluten, Tree Nuts"
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
                />
                <label className="flex items-center gap-2 text-xs font-medium text-amber-950">
                  <input
                    type="checkbox"
                    checked={Boolean(editing.allergensVerified)}
                    onChange={(e) => setEditing({ ...editing, allergensVerified: e.target.checked })}
                  />
                  I confirm these allergen details have been verified by kitchen management (shows on KDS &amp; Online Menu)
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3.5 bg-[#FFF8EC]">
              <button
                type="button"
                onClick={closeEditor}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveProduct}
                className="rounded-lg bg-[#0D1729] px-5 py-2 text-xs font-bold text-[#FFC107] hover:bg-[#17284a]"
              >
                Save Menu Item
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Product Image Upload Modal */}
      {bulkImgModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto">
            <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white">
              <div>
                <h3 className="font-display text-lg font-bold flex items-center gap-2">
                  <Images className="h-5 w-5 text-[#FFC107]" />
                  Bulk Upload Product Photographs
                </h3>
                <p className="text-[11px] text-slate-300">
                  Select multiple dish photos · Auto-matches by filename/SKU · Optimizes to 1200×900 WebP (~100–240 KB)
                </p>
              </div>
              <button type="button" onClick={closeBulkModal}>
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[72vh] overflow-y-auto text-xs">
              <input
                ref={bulkPhotoInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  handleBulkFilesSelected(e.target.files);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                onClick={() => bulkPhotoInputRef.current?.click()}
                className="w-full rounded-xl border-2 border-dashed border-[#0D1729]/25 bg-[#FFF8EC] py-7 px-4 text-center hover:border-[#0D1729]/50 transition space-y-1.5"
              >
                <Upload className="h-6 w-6 mx-auto text-[#0D1729]" />
                <p className="font-display text-sm font-bold text-[#0D1729]">
                  Click to Select Multiple Dish Photos (JPG, PNG, WebP)
                </p>
                <p className="text-[11px] text-slate-500">
                  Tip: Name files like &ldquo;gotaro.jpg&rdquo;, &ldquo;egg-bhurji.png&rdquo;, or &ldquo;ET-SU-01.jpg&rdquo; for automatic matching
                </p>
              </button>

              {bulkItems.length > 0 && (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                  {bulkItems.map((item) => (
                    <div key={item.id} className="p-3 flex flex-wrap sm:flex-nowrap items-center gap-3 bg-white">
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="h-12 w-16 rounded-lg object-cover border border-slate-200 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-800 truncate">{item.file.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {Math.round(item.file.size / 1024)} KB original
                          {item.sizeKb ? ` → ${item.sizeKb} KB WebP` : ''}
                        </p>
                        {item.errorMsg && <p className="text-[11px] text-red-600">{item.errorMsg}</p>}
                      </div>

                      <select
                        value={item.matchedProductId}
                        disabled={item.status === 'uploading' || item.status === 'done'}
                        onChange={(e) =>
                          setBulkItems((prev) =>
                            prev.map((x) =>
                              x.id === item.id ? { ...x, matchedProductId: e.target.value } : x
                            )
                          )
                        }
                        className="w-full sm:w-56 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium"
                      >
                        <option value="">-- Select Menu Item --</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.categoryName})
                          </option>
                        ))}
                      </select>

                      <div className="w-20 text-right shrink-0">
                        {item.status === 'done' && (
                          <span className="font-bold text-emerald-700">Uploaded</span>
                        )}
                        {item.status === 'uploading' && (
                          <span className="font-semibold text-amber-700">Uploading...</span>
                        )}
                        {item.status === 'error' && (
                          <span className="font-semibold text-red-600">Failed</span>
                        )}
                        {item.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => {
                              URL.revokeObjectURL(item.previewUrl);
                              setBulkItems((prev) => prev.filter((x) => x.id !== item.id));
                            }}
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="h-4 w-4 inline" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3.5 bg-[#FFF8EC]">
              <span className="text-xs text-slate-600">
                {bulkItems.filter((i) => i.matchedProductId).length} of {bulkItems.length} photos matched
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeBulkModal}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={bulkUploading || bulkItems.filter((i) => i.matchedProductId && i.status !== 'done').length === 0}
                  onClick={handleRunBulkUpload}
                  className="rounded-lg bg-[#FFC107] px-5 py-2 text-xs font-extrabold text-[#0D1729] hover:bg-[#FFD13B] disabled:opacity-50"
                >
                  {bulkUploading ? 'Optimizing & Uploading...' : 'Upload & Optimize Matched Photos'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
