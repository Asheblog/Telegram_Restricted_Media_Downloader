import { createRoot } from 'react-dom/client';
import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { ThemeProvider, useTheme } from './contexts/ThemeContext';
import { api } from './api/client';
import './index.css';

function LoginApp() {
  const { theme } = useTheme();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!username.trim()) {
      setError('请输入用户名');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    setLoading(true);
    try {
      const res = await api.post<{ success?: boolean; error?: string }>('/api/auth/login', {
        username: username.trim(),
        password,
        remember_me: rememberMe,
      });
      if (res.success) {
        window.location.href = '/';
      } else {
        setError(res.error || '登录失败，请检查用户名和密码。');
      }
    } catch (err) {
      setError((err as Error).message || '登录失败，请检查用户名和密码。');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[420px] space-y-5">
        {/* Brand Lockup */}
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-[12px] bg-brand text-white flex items-center justify-center font-bold text-[20px]">
            T
          </div>
          <div>
            <h1 className="text-[20px] font-bold leading-7 text-primary">TRMD Console</h1>
            <p className="mono text-[12px] text-secondary">
              Telegram Restricted Media Downloader · {theme === 'dark' ? 'Dark' : 'Light'}
            </p>
          </div>
        </div>

        {/* Card */}
        <div className="bg-surface border border-line rounded-[12px] p-7 space-y-4">
          <div>
            <h2 className="text-[16px] font-semibold text-primary">登录控制台</h2>
            <p className="text-[12px] text-secondary mt-0.5">
              使用管理员账号访问远程转存与监听管理台
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-[8px] px-3 py-2 text-[13px]"
              style={{
                backgroundColor: 'var(--color-status-danger-bg)',
                color: 'var(--color-status-danger-text)',
              }}
            >
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="username" className="block text-[12px] text-secondary">
                用户名
              </label>
              <input
                id="username"
                type="text"
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="请输入用户名"
                className="w-full h-[40px] px-3 rounded-[8px] bg-surface border border-line text-[13px] text-primary focus:outline-none focus:border-focus focus:ring-2 focus:ring-focus/20"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="password" className="block text-[12px] text-secondary">
                密码
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPass ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入密码"
                  className="w-full h-[40px] pl-3 pr-10 rounded-[8px] bg-surface border border-line text-[13px] text-primary focus:outline-none focus:border-focus focus:ring-2 focus:ring-focus/20"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-primary cursor-pointer"
                  aria-label={showPass ? '隐藏密码' : '显示密码'}
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <label className="inline-flex items-center gap-2 text-[12px] text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 accent-[var(--color-brand-primary)]"
                />
                保持登录 30 天
              </label>
              <span className="rounded-full px-2.5 py-0.5 text-[11px] font-medium bg-subtle text-secondary">
                HttpOnly Cookie
              </span>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full h-[42px] rounded-[8px] bg-brand hover:bg-brand-hover text-white font-medium text-[14px] transition-colors disabled:opacity-60 cursor-pointer"
            >
              {loading ? '登录中…' : '登 录'}
            </button>
          </form>
        </div>

        <p className="text-center text-[12px] text-muted">
          已启用登录失败限流保护与同源校验 (ADR-0017) · 支持浅色 / 深色主题
        </p>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <LoginApp />
  </ThemeProvider>,
);
