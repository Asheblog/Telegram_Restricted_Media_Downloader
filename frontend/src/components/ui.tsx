import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Check, Info, X, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import clsx from 'clsx';
import { useI18n } from '../contexts/I18nContext';

// ============================================================
// Button
// ============================================================
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'archive';
  size?: 'sm' | 'md';
  fullWidth?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  fullWidth,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-[8px] font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer',
        size === 'md' ? 'h-[34px] px-3.5 text-[13px]' : 'h-[28px] px-2.5 text-[12px]',
        variant === 'primary' && 'bg-brand text-white hover:bg-brand-hover',
        variant === 'secondary' &&
          'bg-surface text-primary border border-line hover:bg-subtle',
        variant === 'ghost' && 'bg-transparent text-secondary hover:bg-subtle hover:text-primary',
        variant === 'danger' &&
          'bg-[var(--color-status-danger-bg)] text-[var(--color-status-danger-text)] border border-[var(--color-status-danger-text)]/40 hover:opacity-90',
        variant === 'archive' &&
          'bg-[var(--color-status-archive-bg)] text-[var(--color-status-archive-text)] border border-[var(--color-status-archive-text)]/30 hover:opacity-90',
        fullWidth && 'w-full',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

// ============================================================
// StatusBadge — Unified semantic pill with 6px dot
// ============================================================
export type BadgeKind =
  | 'running'
  | 'completed'
  | 'queued'
  | 'paused'
  | 'skipped'
  | 'failed'
  | 'archive'
  | 'info';

const BADGE_STYLE: Record<BadgeKind, { bg: string; fg: string; label: string }> = {
  running: {
    bg: 'var(--color-status-running-bg)',
    fg: 'var(--color-status-running-text)',
    label: '运行中',
  },
  completed: {
    bg: 'var(--color-status-success-bg)',
    fg: 'var(--color-status-success-text)',
    label: '已完成',
  },
  queued: {
    bg: 'var(--color-status-warning-bg)',
    fg: 'var(--color-status-warning-text)',
    label: '排队中',
  },
  paused: {
    bg: 'var(--color-status-neutral-bg)',
    fg: 'var(--color-status-neutral-text)',
    label: '已暂停',
  },
  skipped: {
    bg: 'var(--color-status-neutral-bg)',
    fg: 'var(--color-status-neutral-text)',
    label: '跳过',
  },
  failed: {
    bg: 'var(--color-status-danger-bg)',
    fg: 'var(--color-status-danger-text)',
    label: '失败',
  },
  archive: {
    bg: 'var(--color-status-archive-bg)',
    fg: 'var(--color-status-archive-text)',
    label: '归档',
  },
  info: {
    bg: 'var(--color-status-running-bg)',
    fg: 'var(--color-status-running-text)',
    label: '信息',
  },
};

export function statusToBadge(status: string | null | undefined): BadgeKind {
  const s = String(status || '').toLowerCase();
  if (s === 'running') return 'running';
  if (s === 'success' || s === 'completed' || s === 'done') return 'completed';
  if (s === 'pending' || s === 'queued') return 'queued';
  if (s === 'paused' || s === 'pausing') return 'paused';
  if (s === 'skipped' || s === 'skip') return 'skipped';
  if (s === 'failure' || s === 'failed' || s === 'error') return 'failed';
  return 'paused';
}

export function StatusBadge({
  status,
  label,
  kind,
  className,
}: {
  status?: string;
  label?: string;
  kind?: BadgeKind;
  className?: string;
}) {
  const { t } = useI18n();
  const resolvedKind = kind ?? statusToBadge(status);
  const cfg = BADGE_STYLE[resolvedKind];
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[12px] leading-4 font-medium whitespace-nowrap',
        className,
      )}
      style={{ backgroundColor: cfg.bg, color: cfg.fg }}
    >
      <span
        className="inline-block w-[6px] h-[6px] rounded-full shrink-0"
        style={{ backgroundColor: cfg.fg }}
      />
      {label ?? t(`status${resolvedKind.charAt(0).toUpperCase()}${resolvedKind.slice(1)}`, cfg.label)}
    </span>
  );
}

// ============================================================
// Card
// ============================================================
export function Card({
  children,
  className,
  padded = true,
  onClick,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={clsx(
        'bg-surface border border-line rounded-[12px]',
        padded && 'p-4',
        className,
      )}
    >
      {children}
    </div>
  );
}

// ============================================================
// SegmentedTabs
// ============================================================
export interface TabItem<T extends string = string> {
  key: T;
  label: string;
  badge?: string | number;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  className,
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (key: T) => void;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        'inline-flex items-center gap-1 p-1 rounded-[8px] bg-subtle max-w-full overflow-x-auto',
        className,
      )}
    >
      {items.map((it) => {
        const active = it.key === value;
        return (
          <button
            key={it.key}
            type="button"
            onClick={() => onChange(it.key)}
            className={clsx(
              'inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-[13px] whitespace-nowrap transition-colors cursor-pointer',
              active
                ? 'bg-surface text-primary font-medium shadow-xs'
                : 'text-secondary hover:text-primary',
            )}
          >
            <span>{it.label}</span>
            {it.badge !== undefined && (
              <span className="mono text-[11px] opacity-75">{it.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ============================================================
// Input / Select / Textarea
// ============================================================
export function Input({
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={clsx(
        'w-full h-[34px] px-2.5 rounded-[8px] bg-surface border border-line text-primary text-[13px] placeholder:text-muted focus:outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 disabled:opacity-50',
        className,
      )}
      {...rest}
    />
  );
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  size?: 'sm' | 'md';
  fullWidth?: boolean;
}

export function Select({
  size = 'md',
  fullWidth = true,
  className,
  children,
  ...rest
}: SelectProps) {
  return (
    <select
      className={clsx(
        'rounded-[8px] bg-surface border border-line text-primary focus:outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 disabled:opacity-50',
        size === 'md' ? 'h-[34px] px-2.5 text-[13px]' : 'h-[28px] px-2 text-[12px]',
        fullWidth ? 'w-full' : 'w-auto shrink-0',
        className,
      )}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Textarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={clsx(
        'w-full px-2.5 py-2 rounded-[8px] bg-surface border border-line text-primary text-[13px] placeholder:text-muted focus:outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 resize-y',
        className,
      )}
      {...rest}
    />
  );
}

// ============================================================
// Toggle
// ============================================================
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50',
        checked ? 'bg-brand' : 'bg-line',
      )}
    >
      <span
        className={clsx(
          'inline-block h-[16px] w-[16px] rounded-full bg-white transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
        )}
      />
    </button>
  );
}

// ============================================================
// ProgressBar
// ============================================================
export function ProgressBar({
  percent,
  color,
  className,
}: {
  percent: number;
  color?: string;
  className?: string;
}) {
  const clamped = Math.max(0, Math.min(100, Number(percent || 0)));
  return (
    <div className={clsx('h-[6px] w-full rounded-full bg-subtle overflow-hidden', className)}>
      <div
        className="h-full rounded-full transition-all"
        style={{
          width: `${clamped}%`,
          backgroundColor: color || 'var(--color-brand-primary)',
        }}
      />
    </div>
  );
}

// ============================================================
// Checkbox helper
// ============================================================
export function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={clsx(
        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors cursor-pointer',
        checked ? 'bg-brand border-brand text-white' : 'bg-surface border-line',
      )}
    >
      {checked && <Check className="w-3 h-3 stroke-[2.5]" />}
    </button>
  );
}

// ============================================================
// Drawer (Slide-over)
// ============================================================
export function Drawer({
  open,
  title,
  subtitle,
  onClose,
  footer,
  children,
  widthClass = 'max-w-[440px]',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  widthClass?: string;
}) {
  const { t } = useI18n();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <aside
        className={clsx(
          'relative z-10 w-full h-full bg-surface border-l border-line flex flex-col shadow-2xl',
          widthClass,
        )}
      >
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-line shrink-0">
          <div>
            <h2 className="text-[15px] font-semibold text-primary">{title}</h2>
            {subtitle && <p className="text-[12px] text-secondary mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[6px] text-muted hover:text-primary hover:bg-subtle cursor-pointer"
            aria-label={t('close')}
            title={t('close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-4">{children}</div>
        {footer && (
          <div className="px-5 py-3.5 border-t border-line flex items-center justify-end gap-2 bg-surface shrink-0">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
}

// ============================================================
// Modal
// ============================================================
export function Modal({
  open,
  title,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/45" onClick={onClose} />
      <div className="relative z-10 w-full max-w-[520px] max-h-[88vh] bg-surface border border-line rounded-[12px] shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-line">
          <h2 className="text-[15px] font-semibold text-primary">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-[6px] text-muted hover:text-primary hover:bg-subtle cursor-pointer"
            aria-label={t('close')}
            title={t('close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto space-y-3">{children}</div>
        {footer && (
          <div className="px-5 py-3.5 border-t border-line flex justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================
// EmptyState
// ============================================================
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
      <Info className="w-8 h-8 text-muted mb-2 opacity-60" />
      <p className="text-[14px] font-medium text-secondary">{title}</p>
      {description && <p className="text-[12px] text-muted mt-1 max-w-md">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// ============================================================
// Toast System
// ============================================================
interface ToastItem {
  id: number;
  kind: 'info' | 'success' | 'error' | 'warning';
  message: string;
}

interface ToastCtx {
  notify: (message: string, kind?: ToastItem['kind']) => void;
}

const ToastContext = createContext<ToastCtx>({ notify: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback((message: string, kind: ToastItem['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <div className="fixed right-4 bottom-20 lg:bottom-4 z-[70] flex flex-col gap-2 max-w-sm pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-[10px] border border-line bg-surface px-3.5 py-2.5 shadow-lg text-[13px] text-primary"
          >
            {t.kind === 'success' && <CheckCircle2 className="w-4 h-4 text-[var(--color-status-success-text)] shrink-0 mt-0.5" />}
            {t.kind === 'error' && <XCircle className="w-4 h-4 text-[var(--color-status-danger-text)] shrink-0 mt-0.5" />}
            {t.kind === 'warning' && <AlertTriangle className="w-4 h-4 text-[var(--color-status-warning-text)] shrink-0 mt-0.5" />}
            {t.kind === 'info' && <Info className="w-4 h-4 text-[var(--color-status-running-text)] shrink-0 mt-0.5" />}
            <span className="leading-snug break-words">{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastCtx {
  return useContext(ToastContext);
}
