// Pure formatting and helper utilities (unit-testable).

export function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bps: number | null | undefined): string {
  const n = Number(bps || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B/s';
  return `${formatBytes(n)}/s`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function compactSourceLink(link: string | null | undefined): string {
  const s = String(link || '').trim();
  if (!s) return '—';
  return s.replace(/^https?:\/\//i, '');
}

export function safeJsonPretty(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function formatPhoneHint(phone: string): { valid: boolean; message: string } {
  const trimmed = phone.trim();
  if (!trimmed) return { valid: false, message: '请输入电话号码' };
  if (!trimmed.startsWith('+')) {
    return { valid: false, message: '必须以「+地区号」开头，例如 +86 / +44 / +1' };
  }
  if (!/^\+\d{6,15}$/.test(trimmed)) {
    return { valid: false, message: '请输入不含空格或括号的国际格式号码，例如 +447911123456' };
  }
  return { valid: true, message: '' };
}

export const PRIMARY_LINKS: { source: string; target: string }[] = [
  { source: 'https://t.me/example_channel/123', target: 'https://t.me/pikpak_bot' },
  { source: 'https://t.me/', target: 'https://t.me/pikpak_bot' },
];
