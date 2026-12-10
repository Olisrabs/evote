export const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_API_URL || 'https://evote-5ssz.onrender.com').replace(/\/$/, '');

export const resolveAssetUrl = (url) => {
  if (!url) return '/images.jpg';
  if (url.startsWith('/api/')) return `${API_BASE}${url}`;
  return url;
};

const STUDENT_TOKEN_KEY = 'studentToken';
const ADMIN_TOKEN_KEY = 'adminToken';

const safeGet = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeSet = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`Failed to save "${key}":`, err);
  }
};

const safeRemove = (key) => {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
};

export const getAuthToken = (scope = 'student') => {
  return safeGet(scope === 'admin' ? ADMIN_TOKEN_KEY : STUDENT_TOKEN_KEY);
};

export const setAuthToken = (scope, token) => {
  if (!token) return;
  safeSet(scope === 'admin' ? ADMIN_TOKEN_KEY : STUDENT_TOKEN_KEY, token);
};

export const clearAuthToken = (scope) => {
  if (!scope || scope === 'all') {
    safeRemove(STUDENT_TOKEN_KEY);
    safeRemove(ADMIN_TOKEN_KEY);
    return;
  }
  safeRemove(scope === 'admin' ? ADMIN_TOKEN_KEY : STUDENT_TOKEN_KEY);
};

const resolveScope = (path, explicitScope) => {
  if (explicitScope) return explicitScope;
  if (path.startsWith('/api/admin') || path.includes('scope=admin')) return 'admin';
  if (path.startsWith('/api/elections') || path.includes('scope=student')) return 'student';
  return null;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wrapper around fetch that:
 * 1. Routes directly to the deployed backend in production (bypassing Netlify Edge proxy 429s/timeouts).
 * 2. Attaches Authorization: Bearer <token> alongside cookies so iOS Safari / third-party cookie blocking works.
 * 3. Retries once automatically on transient 502/503/504 wake-up responses.
 */
export async function apiFetch(path, options = {}) {
  const { scope, retryOnWake, timeoutMs = 25000, ...fetchOptions } = options;
  const url = path.startsWith('/api') ? `${API_BASE}${path}` : path;

  const tokenScope = resolveScope(path, scope);
  const token = tokenScope ? getAuthToken(tokenScope) : null;

  const headers = new Headers(fetchOptions.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const method = (fetchOptions.method || 'GET').toUpperCase();
  const shouldRetryWake = retryOnWake ?? method === 'GET';
  const maxAttempts = shouldRetryWake ? 2 : 1;

  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...fetchOptions,
        headers,
        credentials: 'include',
        signal: fetchOptions.signal || controller.signal,
      });

      if (attempt < maxAttempts && (response.status === 502 || response.status === 503 || response.status === 504)) {
        await sleep(2000);
        continue;
      }

      return response;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && err?.name !== 'AbortError') {
        await sleep(1500);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

export async function parseApiResponse(response) {
  const text = await response.text().catch(() => '');
  let data = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (data && typeof data === 'object') {
    return { data, errorMessage: data.message || data.error || null };
  }

  if (response.status === 429) {
    return { data: null, errorMessage: 'Too many requests right now. Please wait a few seconds and try again.' };
  }
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    return { data: null, errorMessage: 'Server is waking up or temporarily busy. Please wait a moment and try again.' };
  }
  return {
    data: null,
    errorMessage: response.ok ? null : `Unexpected server response (HTTP ${response.status}). Please try again.`,
  };
}
