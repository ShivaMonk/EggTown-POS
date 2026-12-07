/**
 * Client-side 4:3 food image cropper & WebP optimizer targeting ~100–250 KB
 * at 1200x900 px before uploading to Firebase Cloud Storage.
 */

export interface CropParams {
  zoom: number; // 1.0 to 2.5
  offsetX: number; // -1 to 1
  offsetY: number; // -1 to 1
}

export interface OptimizedImageResult {
  blob: Blob;
  previewUrl: string;
  width: number;
  height: number;
  sizeKb: number;
  mimeType: string;
  qualityUsed: number;
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode selected image file.'));
    img.src = src;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));
}

export async function cropAndOptimizeToWebP(
  source: File | string,
  crop: CropParams = { zoom: 1, offsetX: 0, offsetY: 0 },
  targetWidth = 1200,
  targetHeight = 900,
  targetMaxKb = 250
): Promise<OptimizedImageResult> {
  const objectUrl = typeof source === 'string' ? source : URL.createObjectURL(source);
  try {
    const img = await loadImageElement(objectUrl);
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    const targetRatio = targetWidth / targetHeight;
    const srcRatio = img.naturalWidth / img.naturalHeight;

    let baseCropW = img.naturalWidth;
    let baseCropH = img.naturalHeight;
    if (srcRatio > targetRatio) {
      baseCropW = img.naturalHeight * targetRatio;
    } else {
      baseCropH = img.naturalWidth / targetRatio;
    }

    const zoom = Math.max(1, Math.min(2.5, crop.zoom || 1));
    const cropW = baseCropW / zoom;
    const cropH = baseCropH / zoom;

    const maxPanX = Math.max(0, (img.naturalWidth - cropW) / 2);
    const maxPanY = Math.max(0, (img.naturalHeight - cropH) / 2);

    const sx = (img.naturalWidth - cropW) / 2 - crop.offsetX * maxPanX;
    const sy = (img.naturalHeight - cropH) / 2 - crop.offsetY * maxPanY;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, targetWidth, targetHeight);

    // Encode to WebP and step quality down if > 250 KB while preserving clarity
    const qualities = [0.85, 0.78, 0.72, 0.66, 0.6];
    let bestBlob: Blob | null = null;
    let usedQ = 0.85;

    for (const q of qualities) {
      const b = await canvasToBlob(canvas, 'image/webp', q);
      if (!b) continue;
      bestBlob = b;
      usedQ = q;
      if (b.size <= targetMaxKb * 1024) break;
    }

    // Fallback to JPEG if browser lacks WebP canvas encoder
    if (!bestBlob || bestBlob.type !== 'image/webp') {
      const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.82);
      if (!jpeg) throw new Error('Failed to encode optimized image.');
      bestBlob = jpeg;
      usedQ = 0.82;
    }

    const previewUrl = URL.createObjectURL(bestBlob);
    return {
      blob: bestBlob,
      previewUrl,
      width: targetWidth,
      height: targetHeight,
      sizeKb: Math.round(bestBlob.size / 1024),
      mimeType: bestBlob.type,
      qualityUsed: usedQ,
    };
  } finally {
    if (typeof source !== 'string') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
