// Typed HTTP client for all TRMD WebUI REST endpoints.

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function clientTzOffsetMinutes(): number {
  return new Date().getTimezoneOffset();
}

export function withTzQuery(path: string): string {
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}tz_offset=${clientTzOffsetMinutes()}`;
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers,
  });

  if (resp.status === 401) {
    const data = (await parseJsonSafe(resp)) as { error_code?: string; error?: string };
    if (data?.error_code === 'auth_required') {
      window.location.href = '/';
    }
    throw new ApiError(data?.error || 'Authentication required', 401, data?.error_code || 'auth_required');
  }

  const data = await parseJsonSafe(resp);
  if (!resp.ok) {
    const obj = data as { error_code?: string; error?: string };
    throw new ApiError(
      obj?.error || `Request failed (${resp.status})`,
      resp.status,
      obj?.error_code || `http_${resp.status}`,
    );
  }
  return data as T;
}

export const api = {
  get<T>(path: string): Promise<T> {
    return apiRequest<T>(path, { method: 'GET' });
  },
  post<T>(path: string, body?: unknown): Promise<T> {
    return apiRequest<T>(path, {
      method: 'POST',
      body: body === undefined ? '{}' : JSON.stringify(body),
    });
  },
  put<T>(path: string, body: unknown): Promise<T> {
    return apiRequest<T>(path, { method: 'PUT', body: JSON.stringify(body) });
  },
  patch<T>(path: string, body: unknown): Promise<T> {
    return apiRequest<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
  },
  delete<T>(path: string): Promise<T> {
    return apiRequest<T>(path, { method: 'DELETE' });
  },
};

export async function downloadBlobResponse(resp: Response, fallbackName: string): Promise<void> {
  if (!resp.ok) {
    const data = (await parseJsonSafe(resp)) as { error?: string; error_code?: string };
    throw new ApiError(data?.error || `Download failed (${resp.status})`, resp.status, data?.error_code || 'download_failed');
  }
  const blob = await resp.blob();
  const cd = resp.headers.get('content-disposition') || '';
  const match = /filename="?([^";]+)"?/i.exec(cd);
  const filename = match?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
