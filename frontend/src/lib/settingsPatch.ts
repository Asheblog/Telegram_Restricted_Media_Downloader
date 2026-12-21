// Pure helpers for reading and patching nested { user, global } runtime settings.

export interface SanitizedSecret {
  configured: boolean;
  value: string;
}

export function isSanitizedSecret(value: unknown): value is SanitizedSecret {
  return (
    typeof value === 'object' &&
    value !== null &&
    'configured' in value &&
    typeof (value as Record<string, unknown>).configured === 'boolean' &&
    'value' in value
  );
}

export function getRawNested(
  obj: Record<string, unknown>,
  path: string,
  fallback: unknown = undefined,
): unknown {
  const parts = path.split('.');
  let cur: unknown = obj;
  for (const p of parts) {
    if (!cur || typeof cur !== 'object') return fallback;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur === undefined || cur === null ? fallback : cur;
}

export function getSettingValue(
  obj: Record<string, unknown>,
  path: string,
  fallback: unknown = '',
): unknown {
  const raw = getRawNested(obj, path, undefined);
  if (raw === undefined) return fallback;
  if (isSanitizedSecret(raw)) {
    return raw.value === undefined || raw.value === null ? fallback : raw.value;
  }
  return raw;
}

export function isSecretConfigured(obj: Record<string, unknown>, path: string): boolean {
  const raw = getRawNested(obj, path, undefined);
  return isSanitizedSecret(raw) ? Boolean(raw.configured) : false;
}

export function setSettingPath(
  base: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const clone = structuredClone(base || {});
  const parts = path.split('.');
  let cur: Record<string, unknown> = clone;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!cur[key] || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
  return clone;
}

const SENSITIVE_KEYS = new Set(['api_hash', 'bot_token', 'password', 'username']);

export function buildSettingsPatch(
  draft: Record<string, unknown>,
  dirtyPaths: Iterable<string>,
  sourceSettings?: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const patch: Record<string, Record<string, unknown>> = {};
  for (const path of dirtyPaths) {
    const parts = path.split('.');
    const leaf = parts[parts.length - 1];
    const value = getRawNested(draft, path, undefined);
    if (SENSITIVE_KEYS.has(leaf)) {
      if (isSanitizedSecret(value)) continue;
      if (value === '' || value === null || value === undefined) continue;
      if (
        sourceSettings &&
        isSanitizedSecret(getRawNested(sourceSettings, path, undefined)) &&
        value === ''
      ) {
        continue;
      }
    }
    const root = parts[0];
    if (!patch[root] || typeof patch[root] !== 'object') patch[root] = {};
    let cur: Record<string, unknown> = patch[root];
    for (let i = 1; i < parts.length - 1; i++) {
      const key = parts[i];
      if (!cur[key] || typeof cur[key] !== 'object') cur[key] = {};
      cur = cur[key] as Record<string, unknown>;
    }
    cur[parts[parts.length - 1]] = value;
  }
  return patch;
}
