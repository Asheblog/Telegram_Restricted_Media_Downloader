import { createContext, useContext, useState, type ReactNode } from 'react';

export type Lang = 'zh' | 'en';

const DICT: Record<string, { zh: string; en: string }> = {
  appTitle: { zh: 'TRMD Console', en: 'TRMD Console' },
  navOverview: { zh: '工作台概览', en: 'Overview' },
  navTransfers: { zh: '转存与下载', en: 'Transfers & Downloads' },
  navWatches: { zh: '实时监听', en: 'Live Watches' },
  navMedia: { zh: '媒体与归档', en: 'Media & Archive' },
  navLogs: { zh: '系统日志', en: 'System Logs' },
  navSettings: { zh: '系统设置', en: 'Settings' },
  sidebarCollapse: { zh: '折叠侧栏', en: 'Collapse sidebar' },
  sidebarExpand: { zh: '展开侧栏', en: 'Expand sidebar' },
  switchLanguage: { zh: '切换语言', en: 'Switch language' },
  logout: { zh: '退出登录', en: 'Sign Out' },
  refresh: { zh: '刷新', en: 'Refresh' },
  cancel: { zh: '取消', en: 'Cancel' },
  save: { zh: '保存', en: 'Save' },
  saving: { zh: '保存中…', en: 'Saving…' },
  retry: { zh: '重试', en: 'Retry' },
  retryFailed: { zh: '重试选中失败项', en: 'Retry Failed' },
  cleanupSelected: { zh: '清理选中', en: 'Clean Selected' },
  scanCleanable: { zh: '扫描可清理文件', en: 'Scan Media' },
  pause: { zh: '暂停', en: 'Pause' },
  resume: { zh: '恢复', en: 'Resume' },
  delete: { zh: '删除', en: 'Delete' },
  detail: { zh: '详情', en: 'Details' },
  empty: { zh: '暂无数据', en: 'No data yet' },
  sseLive: { zh: 'SSE 实时推送', en: 'SSE Live' },
  sseConnecting: { zh: 'SSE 重连中', en: 'SSE Reconnecting' },
  ssePaused: { zh: 'SSE 已暂停', en: 'SSE Paused' },
  sseOffline: { zh: 'SSE 离线', en: 'SSE Offline' },
  selfHostedConsole: { zh: 'TRMD 自托管控制台', en: 'TRMD self-hosted console' },
  themeLight: { zh: '浅色', en: 'Light' },
  themeDark: { zh: '暗色', en: 'Dark' },
};

interface I18nCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  toggleLang: () => void;
  t: (key: string, fallback?: string) => string;
}

const STORAGE_KEY = 'trmd_lang_v2';
const I18nContext = createContext<I18nCtx>({
  lang: 'zh',
  setLang: () => {},
  toggleLang: () => {},
  t: (k, f) => f ?? k,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      // ignore
    }
    return 'zh';
  });

  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
      localStorage.setItem('language', l);
    } catch {
      // ignore
    }
  };

  const toggleLang = () => setLang(lang === 'zh' ? 'en' : 'zh');

  const t = (key: string, fallback?: string): string => {
    const entry = DICT[key];
    if (entry) return entry[lang];
    return fallback ?? key;
  };

  return (
    <I18nContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nCtx {
  return useContext(I18nContext);
}
