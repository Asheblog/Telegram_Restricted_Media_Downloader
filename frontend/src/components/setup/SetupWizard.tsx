import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ArrowRight, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../../api/client';
import type { AuthStatusResponse, RcloneTestResponse, SetupStatusResponse } from '../../api/types';
import { Button, Card, Input, useToast } from '../ui';
import { formatPhoneHint } from '../../lib/format';
import { useI18n } from '../../contexts/I18nContext';

export function SetupWizard({ status }: { status: SetupStatusResponse }) {
  const { notify } = useToast();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Step 1: API credentials
  const [apiId, setApiId] = useState('');
  const [apiHash, setApiHash] = useState('');
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [proxyScheme, setProxyScheme] = useState('socks5');
  const [proxyHost, setProxyHost] = useState('');
  const [proxyPort, setProxyPort] = useState('');

  // Step 2: Telegram Auth
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');

  // Step 3: rclone
  const [remote, setRemote] = useState(status.steps.rclone.remote);
  const [rcloneUser, setRcloneUser] = useState('');
  const [rclonePass, setRclonePass] = useState('');

  // Step 4: Bot token
  const [botToken, setBotToken] = useState('');

  const current = status.current_step;
  const auth = useQuery({
    queryKey: ['telegram-auth-status'],
    queryFn: () => api.get<AuthStatusResponse>('/api/auth/status'),
    enabled: current === 'telegram',
    refetchInterval: 1500,
  });
  const authState = auth.data ?? { step: 'pending' };
  const authDone = current === 'telegram' && authState.step === 'done';

  useEffect(() => {
    if (authDone) void queryClient.invalidateQueries({ queryKey: ['setup-status'] });
  }, [authDone, queryClient]);

  function updateStatus(next: SetupStatusResponse) {
    queryClient.setQueryData(['setup-status'], next);
  }

  async function submitApi() {
    if (!apiId.trim() || !apiHash.trim()) {
      setError('请填写 API ID 与 API Hash');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        api_id: apiId.trim(),
        api_hash: apiHash.trim(),
        proxy: proxyEnabled ? {
          enable_proxy: true, scheme: proxyScheme, hostname: proxyHost.trim(), port: Number(proxyPort),
        } : { enable_proxy: false },
      };
      updateStatus(await api.post<SetupStatusResponse>('/api/setup/api', payload));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitTelegramAuth(kind: string, value: Record<string, unknown>) {
    setBusy(true);
    setError('');
    try {
      await api.post('/api/auth/submit', { step: kind, ...value });
      await auth.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitRclone() {
    if (!rcloneUser.trim() || !rclonePass) {
      setError('请输入 PikPak 账号与密码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const next = await api.post<SetupStatusResponse>('/api/setup/rclone', {
        remote: remote.trim() || 'pikpak',
        username: rcloneUser.trim(),
        password: rclonePass,
      });
      notify('rclone 配置并验证成功', 'success');
      updateStatus(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function testExistingRclone() {
    setBusy(true);
    setError('');
    try {
      const { probe, status: next } = await api.post<RcloneTestResponse>('/api/setup/rclone/test', {
        remote: remote.trim() || 'pikpak',
      });
      if (!probe.ok) {
        setError(probe.message);
      } else {
        notify('已有 Remote 已验证并启用', 'success');
        updateStatus(next);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitBot() {
    setBusy(true);
    setError('');
    try {
      const next = await api.post<SetupStatusResponse>('/api/setup/bot', { bot_token: botToken.trim() });
      notify('Bot Token 已保存', 'success');
      updateStatus(next);
    } catch (e) {
      if (e instanceof ApiError) setError(e.message);
      else setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function skipBot() {
    setBusy(true);
    setError('');
    try {
      updateStatus(await api.post<SetupStatusResponse>('/api/setup/bot/skip', {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const steps = [
    { key: 'api', num: '1', label: '1. API 凭证', sub: status.steps.api.done ? '已完成' : '待配置' },
    { key: 'telegram', num: '2', label: '2. Telegram 登录', sub: status.steps.telegram.done ? '已完成' : '等待登录' },
    { key: 'rclone', num: '3', label: '3. PikPak rclone', sub: status.steps.rclone.done ? '已完成' : '必选' },
    { key: 'bot', num: '4', label: '4. Bot Token', sub: status.steps.bot.done ? '已完成' : '可选' },
  ];

  return (
    <div className="min-h-screen bg-canvas py-8 px-4 flex flex-col items-center justify-center">
      <div className="w-full max-w-[600px] space-y-3.5">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-[8px] bg-brand text-white flex items-center justify-center font-bold text-[16px]">
            T
          </div>
          <div>
            <h1 className="text-[20px] font-bold leading-7 text-primary">TRMD 首次初始化配置</h1>
            <p className="text-[12px] text-secondary">4 步完成自托管环境接入（约需 2 分钟）</p>
          </div>
        </div>

        {/* Stepper */}
        <Card className="flex flex-wrap items-center gap-2 py-3">
          {steps.map((s, idx) => {
            const active = s.key === current;
            const done = s.sub === '已完成';
            return (
              <div key={s.key} className="flex items-center gap-2 flex-1 min-w-[110px]">
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-[12px] font-medium shrink-0 ${
                    done
                      ? 'bg-[var(--color-status-success-bg)] text-[var(--color-status-success-text)]'
                      : active
                        ? 'bg-accent-soft text-accent'
                        : 'bg-subtle text-muted'
                  }`}
                >
                  {done ? <Check className="w-3.5 h-3.5" /> : s.num}
                </div>
                <div className="min-w-0">
                  <div className={`text-[12px] truncate ${active ? 'text-accent font-medium' : 'text-primary'}`}>
                    {s.label}
                  </div>
                  <div className="text-[11px] text-muted">{active ? '当前步骤' : s.sub}</div>
                </div>
                {idx < steps.length - 1 && <div className="hidden sm:block flex-1 h-px bg-line mx-1" />}
              </div>
            );
          })}
        </Card>

        {/* Error Banner */}
        {(error || (current === 'telegram' && (auth.error?.message || authState.error))) && (
          <div
            role="alert"
            className="rounded-[8px] px-3.5 py-2.5 text-[13px]"
            style={{
              backgroundColor: 'var(--color-status-danger-bg)',
              color: 'var(--color-status-danger-text)',
            }}
          >
            {error || auth.error?.message || authState.error}
          </div>
        )}

        {/* Step Card */}
        <Card className="p-6 space-y-4">
          {current === 'api' && (
            <>
              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[12px] bg-accent-soft text-accent font-medium">
                  步骤 1 / 4
                </span>
                <h2 className="text-[18px] font-bold mt-2 text-primary">Telegram API 凭证</h2>
                <p className="text-[12px] text-secondary mt-1">
                  前往 my.telegram.org 创建应用后填写 api_id 与 api_hash。
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">API ID</label>
                <Input
                  className="mono"
                  value={apiId}
                  onChange={(e) => setApiId(e.target.value)}
                  placeholder="12345678"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">API Hash</label>
                <Input
                  type="password"
                  className="mono"
                  value={apiHash}
                  onChange={(e) => setApiHash(e.target.value)}
                  placeholder="32 位字符串"
                />
              </div>
              <details className="text-[13px]">
                <summary className="cursor-pointer text-secondary">可选：网络代理设置</summary>
                <div className="mt-2.5 space-y-2">
                  <label className="inline-flex items-center gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      checked={proxyEnabled}
                      onChange={(e) => setProxyEnabled(e.target.checked)}
                    />
                    启用代理
                  </label>
                  {proxyEnabled && (
                    <div className="grid grid-cols-3 gap-2">
                      <Input value={proxyScheme} onChange={(e) => setProxyScheme(e.target.value)} placeholder="socks5" />
                      <Input value={proxyHost} onChange={(e) => setProxyHost(e.target.value)} placeholder="127.0.0.1" />
                      <Input value={proxyPort} onChange={(e) => setProxyPort(e.target.value)} placeholder="10808" />
                    </div>
                  )}
                </div>
              </details>
              <div className="flex justify-end pt-2">
                <Button variant="primary" disabled={busy} onClick={() => void submitApi()}>
                  保存并继续 <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </>
          )}

          {current === 'telegram' && (
            <>
              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[12px] bg-accent-soft text-accent font-medium">
                  步骤 2 / 4
                </span>
                <h2 className="text-[18px] font-bold mt-2 text-primary">Telegram 账号登录</h2>
                <p className="text-[12px] text-secondary mt-1">
                  使用 Telegram 绑定手机号完成 WebUI 会话授权。
                </p>
              </div>
              {authState.hint && <p className="text-[12px] text-secondary">{authState.hint}</p>}

              {authState.step === 'pending' || authState.step === 'preparing' ? (
                <div className="rounded-[8px] bg-subtle p-4 text-[13px] text-secondary">
                  正在连接 Telegram，准备登录流程中…
                  {authState.message && <div className="mt-1 text-primary">{authState.message}</div>}
                </div>
              ) : authState.step === 'qr' ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-center rounded-[8px] bg-white p-3 border border-line-subtle">
                    {authState.qr_image ? (
                      <img
                        src={authState.qr_image}
                        alt="Telegram QR Login"
                        className="w-[220px] h-[220px] block"
                      />
                    ) : (
                      <div className="py-16 text-[13px] text-secondary">{t('authQrExpired')}</div>
                    )}
                  </div>
                  <div className="text-center space-y-1">
                    <div className="text-[13px] font-medium text-primary">{t('authQrWaiting')}</div>
                    <div className="text-[12px] text-muted">{t('authQrHint')}</div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void submitTelegramAuth('qr', { action: 'refresh_qr', mode: 'qr' })}
                    >
                      {t('authQrRefresh')}
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void submitTelegramAuth('qr', { mode: 'phone' })}
                    >
                      {t('authQrUsePhone')}
                    </Button>
                  </div>
                </div>
              ) : authState.step === 'phone' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-[12px] text-secondary">{t('authModePhone')} · 电话号码（国际格式）</label>
                    <Input
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+447911123456"
                    />
                    <div className="text-[12px] text-muted">
                      必须以「+地区号」开头，如中国 +86、美国 +1、英国 +44（不要加空格或括号）
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void submitTelegramAuth('phone', { mode: 'qr' })}
                    >
                      {t('authQrUseQr')}
                    </Button>
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => {
                        const check = formatPhoneHint(phone);
                        if (!check.valid) {
                          setError(check.message);
                          return;
                        }
                        void submitTelegramAuth('phone', { value: phone.trim(), phone: phone.trim() });
                      }}
                    >
                      发送验证码
                    </Button>
                  </div>
                  <div className="text-[12px] text-muted">{t('authQrAltTip')}</div>
                </div>
              ) : authState.step === 'code' || authState.step === 'email_code' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-[12px] text-secondary">验证码</label>
                    <Input
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="输入 Telegram 验证码"
                      className="mono"
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() =>
                        void submitTelegramAuth(authState.step, { value: code.trim(), code: code.trim() })
                      }
                    >
                      验证
                    </Button>
                  </div>
                </div>
              ) : authState.step === 'password' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-[12px] text-secondary">两步验证密码</label>
                    <Input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="输入 2FA 密码"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button variant="secondary" disabled={busy} onClick={() => void submitTelegramAuth('password', { password: '' })}>
                      使用恢复代码
                    </Button>
                    <Button
                      variant="primary"
                      disabled={busy || !password.trim()}
                      onClick={() =>
                        void submitTelegramAuth('password', {
                          value: password,
                          password,
                        })
                      }
                    >
                      验证
                    </Button>
                  </div>
                </div>
              ) : authState.step === 'recovery_code' ? (
                <div className="space-y-3">
                  <Input
                    value={recoveryCode}
                    onChange={(e) => setRecoveryCode(e.target.value)}
                    placeholder="输入恢复代码"
                  />
                  <div className="flex justify-end">
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() =>
                        void submitTelegramAuth('recovery_code', { recovery_code: recoveryCode.trim() })
                      }
                    >
                      提交恢复代码
                    </Button>
                  </div>
                </div>
              ) : authState.step === 'signup' ? (
                <div className="space-y-3">
                  <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="名字" />
                  <Input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="姓氏（可选）" />
                  <div className="flex justify-end">
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() =>
                        void submitTelegramAuth('signup', {
                          first_name: firstName.trim(),
                          last_name: lastName.trim(),
                        })
                      }
                    >
                      完成注册
                    </Button>
                  </div>
                </div>
              ) : authState.step === 'done' ? (
                <div className="rounded-[8px] bg-[var(--color-status-success-bg)] p-4 text-[13px] text-[var(--color-status-success-text)] flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5" />
                  登录成功{authState.user ? `：${authState.user}` : ''}
                </div>
              ) : (
                <div className="space-y-2 text-[13px]">
                  <div className="text-[var(--color-status-danger-text)]">
                    {authState.error || '等待 Telegram 授权状态…'}
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => void auth.refetch()}>
                    重新检查状态
                  </Button>
                </div>
              )}

            </>
          )}

          {current === 'rclone' && (
            <>
              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[12px] bg-accent-soft text-accent font-medium">
                  步骤 3 / 4 · 必选
                </span>
                <h2 className="text-[18px] font-bold mt-2 text-primary">配置 PikPak rclone 归档通道</h2>
                <p className="text-[12px] text-secondary mt-1">
                  下载回退与按来源频道归档必须先配通 rclone，系统将自动写入配置并探测连通性。
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">Remote 名称</label>
                <Input className="mono" value={remote} onChange={(e) => setRemote(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">PikPak 账号（邮箱或手机号）</label>
                <Input value={rcloneUser} onChange={(e) => setRcloneUser(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">PikPak 密码</label>
                <Input type="password" value={rclonePass} onChange={(e) => setRclonePass(e.target.value)} />
              </div>
              <div className="rounded-[8px] bg-accent-soft px-3 py-2.5 text-[12px] text-accent">
                提示：初始化完成后可在「系统设置 → PikPak 多账号」绑定最多 5 个账号并一键切换激活。
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button variant="secondary" disabled={busy} onClick={() => void queryClient.invalidateQueries({ queryKey: ['setup-status'] })}>
                  刷新状态
                </Button>
                <div className="flex gap-2">
                  <Button variant="secondary" disabled={busy} onClick={() => void testExistingRclone()}>
                    验证并启用已有 Remote
                  </Button>
                  <Button variant="primary" disabled={busy} onClick={() => void submitRclone()}>
                    保存并验证
                  </Button>
                </div>
              </div>
            </>
          )}

          {current === 'bot' && (
            <>
              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[12px] bg-subtle text-secondary font-medium">
                  步骤 4 / 4 · 可选
                </span>
                <h2 className="text-[18px] font-bold mt-2 text-primary">连接 Telegram Bot</h2>
                <p className="text-[12px] text-secondary mt-1">
                  在 @BotFather 创建机器人并粘贴 Token。不填可跳过，稍后可在系统设置补配。
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] text-secondary">Bot Token</label>
                <Input
                  type="password"
                  className="mono"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder="123456:ABC-DEF..."
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="secondary" disabled={busy} onClick={() => void skipBot()}>
                  跳过此步
                </Button>
                <Button variant="primary" disabled={busy} onClick={() => void submitBot()}>
                  保存并验证
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
