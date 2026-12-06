import { getBackendBaseUrl } from './apiClient';

const SHARE_DB_NAME = 'softscani-share-db';
const SHARE_STORE_NAME = 'shared_files';
const LAST_SHOP_KEY = 'softscani_last_shop_params';

export interface SavedShopParams {
  q?: string | null;
  shopId?: string | null;
}

export function saveLastShopParams(params: SavedShopParams): void {
  try {
    if (params.q || params.shopId) {
      localStorage.setItem(LAST_SHOP_KEY, JSON.stringify({ q: params.q || null, shopId: params.shopId || null }));
    }
  } catch (err) {
    console.error('Failed saving last shop params:', err);
  }
}

export function getLastShopParams(): SavedShopParams {
  try {
    const raw = localStorage.getItem(LAST_SHOP_KEY);
    return raw ? (JSON.parse(raw) as SavedShopParams) : {};
  } catch {
    return {};
  }
}

export async function consumeSharedFilesFromPwa(): Promise<File[]> {
  if (!('indexedDB' in window)) return [];

  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE_NAME)) {
        req.result.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const records = await new Promise<Array<{ name: string; type: string; blob: Blob }>>((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(SHARE_STORE_NAME);
    const getAll = store.getAll();
    getAll.onsuccess = () => {
      const items = (getAll.result as Array<{ name: string; type: string; blob: Blob }>) ?? [];
      store.clear();
      resolve(items);
    };
    getAll.onerror = () => reject(getAll.error);
  });

  return records.map((item) => new File([item.blob], item.name, { type: item.type || item.blob.type }));
}

export function generateShopPngIconDataUrl(shopName: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#0078D4';
  ctx.fillRect(0, 0, 192, 192);

  const initials =
    shopName
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('') || 'SS';

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 74px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, 96, 86);

  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '600 20px "Segoe UI", Arial, sans-serif';
  ctx.fillText('PRINT', 96, 152);

  return canvas.toDataURL('image/png');
}

export type BrowserPlatformType = 'ios_safari' | 'android_chromium' | 'desktop' | 'other';

export function detectBrowserPlatform(): BrowserPlatformType {
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIos) return 'ios_safari';
  if (/Android/i.test(ua)) return 'android_chromium';
  if (/Windows|Macintosh|Linux/i.test(ua)) return 'desktop';
  return 'other';
}

export function applyDynamicShopPwaMetadata(shopName: string, qToken: string | null, shopId: string | null): void {
  document.title = `${shopName} — SoftScani`;

  const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (appleTitle) {
    appleTitle.setAttribute('content', shopName);
  } else {
    const meta = document.createElement('meta');
    meta.name = 'apple-mobile-web-app-title';
    meta.content = shopName;
    document.head.appendChild(meta);
  }

  const pngDataUrl = generateShopPngIconDataUrl(shopName);
  if (pngDataUrl) {
    let appleIcon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (!appleIcon) {
      appleIcon = document.createElement('link');
      appleIcon.rel = 'apple-touch-icon';
      document.head.appendChild(appleIcon);
    }
    appleIcon.href = pngDataUrl;
  }

  const query = new URLSearchParams({ name: shopName, origin: window.location.origin });
  if (qToken) query.set('q', qToken);
  else if (shopId) query.set('shopId', shopId);

  let manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!manifestLink) {
    manifestLink = document.createElement('link');
    manifestLink.rel = 'manifest';
    document.head.appendChild(manifestLink);
  }
  manifestLink.crossOrigin = 'anonymous';
  const baseUrl = getBackendBaseUrl();
  manifestLink.href = `${baseUrl}/api/kiosk/manifest.webmanifest?${query.toString()}`;
}
