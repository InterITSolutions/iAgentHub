/** Uploads files to the server over POST /upload and opens the browser's file chooser. */

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

export interface UploadOptions {
  fetchImpl?: typeof fetch;
  onAuthLost?: () => void;
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
};

export function extensionForMime(mime: string): string {
  return MIME_EXT[mime.toLowerCase()] ?? 'bin';
}

/** Streams raw file bytes to POST /upload and returns the saved server path. */
export async function uploadBytes(name: string, data: Blob | Uint8Array, opts: UploadOptions = {}): Promise<string> {
  const size = data instanceof Blob ? data.size : data.byteLength;
  const cleanName = (name || 'file').trim() || 'file';
  if (size > MAX_UPLOAD_BYTES) {
    throw new Error(`${cleanName} is larger than 200 MB, so it can not be uploaded.`);
  }
  const fetchFn = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const body = data instanceof Blob ? data : new Blob([new Uint8Array(data)]);
  const url = `/upload?name=${encodeURIComponent(cleanName)}`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(cleanName),
      },
      body,
    });
  } catch {
    throw new Error('Could not upload the file. Check the connection and try again.');
  }
  let payload: { path?: string; error?: string } | null = null;
  try {
    payload = (await res.json()) as { path?: string; error?: string };
  } catch {
    payload = null;
  }
  if (res.status === 401 || res.status === 403) {
    opts.onAuthLost?.();
    throw new Error(payload?.error || 'Your session ended. Sign in again.');
  }
  if (!res.ok) {
    throw new Error(payload?.error || `Upload failed (${res.status}).`);
  }
  if (!payload?.path || typeof payload.path !== 'string') {
    throw new Error('The server did not return a path for the uploaded file.');
  }
  return payload.path;
}

/** Opens the browser's native file picker and uploads the chosen files. Returns [] if cancelled. */
export function pickBrowserFiles(opts: UploadOptions = {}): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;

    let settled = false;
    let focusTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(focusTimer);
      window.removeEventListener('focus', onFocus);
      input.remove();
    };

    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!files.length) {
        resolve([]);
        return;
      }
      void Promise.all(files.map((f) => uploadBytes(f.name, f, opts))).then(resolve, reject);
    };

    const onFocus = () => {
      // Fallback for browsers that do not fire the input 'cancel' event.
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => done([...(input.files ?? [])]), 400);
    };

    input.addEventListener('change', () => done([...(input.files ?? [])]));
    input.addEventListener('cancel', () => done([]));
    window.addEventListener('focus', onFocus);
    document.body.appendChild(input);
    input.click();
  });
}

/** Decodes a data: URL directly without fetch(), so strict connect-src 'self' CSP never blocks it. */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || comma < 0) {
    throw new Error('Not a valid image.');
  }
  const meta = dataUrl.slice(5, comma);
  const raw = dataUrl.slice(comma + 1);
  const mime = meta.split(';')[0] || 'image/png';
  const isBase64 = meta.split(';').includes('base64');
  if (isBase64) {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(raw)], { type: mime });
}
