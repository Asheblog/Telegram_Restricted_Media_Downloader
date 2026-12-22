import { createContext, useContext, useState, type ReactNode } from 'react';

export type Lang = 'zh' | 'en';

const DICT: Record<string, { zh: string; en: string }> = {
  appTitle: { zh: 'TRMD Console', en: 'TRMD Console' },
  workspaceGroup: { zh: '工作区', en: 'WORKSPACE' },
  allWorkspaces: { zh: '全部工作区', en: 'All Workspaces' },
  navOverview: { zh: '工作台概览', en: 'Overview' },
  navTransfers: { zh: '转存与下载', en: 'Transfers & Downloads' },
  navWatches: { zh: '实时监听', en: 'Live Watches' },
  navMedia: { zh: '媒体与归档', en: 'Media & Archive' },
  navLogs: { zh: '系统日志', en: 'System Logs' },
  navSettings: { zh: '系统设置', en: 'Settings' },
  mobOverview: { zh: '概览', en: 'Overview' },
  mobTransfers: { zh: '转存', en: 'Transfers' },
  mobWatches: { zh: '监听', en: 'Watches' },
  mobMore: { zh: '更多', en: 'More' },
  toggleTheme: { zh: '切换主题', en: 'Toggle theme' },
  sidebarCollapse: { zh: '折叠侧栏', en: 'Collapse sidebar' },
  sidebarExpand: { zh: '展开侧栏', en: 'Expand sidebar' },
  switchLanguage: { zh: '切换语言', en: 'Switch language' },
  switchToEnglish: { zh: '切换 English', en: 'Switch to English' },
  switchToChinese: { zh: '切换中文', en: 'Switch to 中文' },
  logout: { zh: '退出登录', en: 'Sign Out' },
  refresh: { zh: '刷新', en: 'Refresh' },
  refreshData: { zh: '刷新数据', en: 'Refresh' },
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
  filterAll: { zh: '全部', en: 'All' },
  sseLive: { zh: 'SSE 实时推送', en: 'SSE Live' },
  sseConnecting: { zh: 'SSE 重连中', en: 'SSE Reconnecting' },
  ssePaused: { zh: 'SSE 已暂停', en: 'SSE Paused' },
  sseOffline: { zh: 'SSE 离线', en: 'SSE Offline' },
  selfHostedConsole: { zh: 'TRMD 自托管控制台', en: 'TRMD self-hosted console' },
  themeLight: { zh: '浅色', en: 'Light' },
  themeDark: { zh: '暗色', en: 'Dark' },
  unitItems: { zh: '项', en: 'items' },
  unitChannels: { zh: '个频道', en: 'channels' },
  prevPage: { zh: '上一页', en: 'Prev' },
  nextPage: { zh: '下一页', en: 'Next' },

  // Overview
  overviewSubtitle: {
    zh: '实时监控转存吞吐、运行中任务、监听规则与通道健康',
    en: 'Monitor transfer throughput, active tasks, watch rules, and channel health.',
  },
  newTransferTask: { zh: '新建转存任务', en: 'New Transfer Task' },
  kpiActiveTasks: { zh: '活跃转存任务', en: 'Active Tasks' },
  kpiRunningPendingPaused: {
    zh: '运行中 · 排队中 · 已暂停',
    en: 'running · queued · paused',
  },
  kpi7dDownloads: { zh: '近 7 日下载总量', en: '7-Day Downloads' },
  kpiSuccessRateFail: { zh: '成功率', en: 'Success rate' },
  kpiFailed: { zh: '失败', en: 'failed' },
  kpiCompletedTotal: { zh: '已完成 / 总转存任务', en: 'Completed / Total Tasks' },
  kpiTotalFailedTasks: { zh: '累计失败任务', en: 'Cumulative failed tasks' },
  kpiFailedItems: { zh: '待处理失败项', en: 'Failed Items' },
  kpiClickToRetry: { zh: '点击直达媒体重试 →', en: 'Click to retry media →' },
  throughputTitle: { zh: '近 7 日频道吞吐分布', en: '7-Day Channel Throughput' },
  throughputSummary: { zh: '总计', en: 'Total' },
  throughputChannelsCovered: { zh: '覆盖', en: 'across' },
  throughputNoData: { zh: '暂无近 7 日频道下载统计数据', en: 'No 7-day channel stats yet' },
  activeTasksTitle: { zh: '运行中与排队转存任务', en: 'Active & Queued Transfer Tasks' },
  viewAllTasks: { zh: '查看全部任务', en: 'View all tasks' },
  noActiveTasks: { zh: '当前没有运行中或排队中的转存任务', en: 'No active or queued transfer tasks' },
  channelHealthTitle: { zh: '通道与存储健康', en: 'Channel & Storage Health' },
  telegramSession: { zh: 'Telegram 会话', en: 'Telegram Session' },
  telegramSessionDesc: { zh: 'WebUI 与 Bot 接入', en: 'WebUI & Bot connectivity' },
  statusReady: { zh: '就绪', en: 'Ready' },
  pikpakRclone: { zh: 'PikPak rclone', en: 'PikPak rclone' },
  statusConfigured: { zh: '已配置', en: 'Configured' },
  statusChecking: { zh: '检查中', en: 'Checking' },
  sqlitePersistence: { zh: 'SQLite 持久化', en: 'SQLite Storage' },
  sqlitePersistenceDesc: { zh: 'WAL 模式 · 后台线程维护', en: 'WAL mode · background maintenance' },
  statusNormal: { zh: '正常', en: 'Healthy' },
  diskFreeSpace: { zh: '本地磁盘可用空间', en: 'Local Disk Free Space' },
  diskProbePath: { zh: '探测路径', en: 'Probe path' },
  currentTransferSpeed: { zh: '当前实时传输速率', en: 'Current transfer speed' },
  quickRetryFailedTitle: { zh: '失败项快捷处理', en: 'Failed Items Quick Actions' },
  quickRetryOne: { zh: '一键重试', en: 'Retry All' },
  noFailedItemsNow: { zh: '当前无待处理失败项', en: 'No pending failed items' },

  // Transfers
  transfersSubtitle: {
    zh: '统一管理转存任务、频道下载、本地上传与操作历史',
    en: 'Manage transfer tasks, channel downloads, local uploads, and operation history.',
  },
  tabTransferTasks: { zh: '转存任务', en: 'Transfer Tasks' },
  tabChannelDownload: { zh: '频道下载', en: 'Channel Download' },
  tabLocalUpload: { zh: '本地上传', en: 'Local Upload' },
  tabOperationHistory: { zh: '操作历史', en: 'Operation History' },
  filterActiveQueue: { zh: '运行/排队', en: 'Active / Queued' },
  filterPaused: { zh: '已暂停', en: 'Paused' },
  filterFailed: { zh: '异常', en: 'Failed' },
  filterCompleted: { zh: '已完成', en: 'Completed' },
  colId: { zh: 'ID', en: 'ID' },
  colSourceContent: { zh: '来源链接 / 内容', en: 'Source / Content' },
  colTargetProfile: { zh: '目标配置', en: 'Target Profile' },
  colProgress: { zh: '进度', en: 'Progress' },
  colStatus: { zh: '状态', en: 'Status' },
  colUpdatedAt: { zh: '更新时间', en: 'Updated' },
  colActions: { zh: '操作', en: 'Actions' },
  emptyTasksTitle: { zh: '还没有转存任务', en: 'No transfer tasks yet' },
  emptyTasksDesc: { zh: '点击右上角「新建转存任务」创建第一个任务。', en: 'Click "New Transfer Task" to create your first task.' },

  // Watches
  watchesSubtitle: {
    zh: '监听下载与监听转发规则、评论区延迟队列与转发事件流',
    en: 'Manage watch rules, deferred comment queues, and real-time event streams.',
  },
  importJson: { zh: '导入 JSON', en: 'Import JSON' },
  exportJson: { zh: '导出 JSON', en: 'Export JSON' },
  newWatch: { zh: '新建监听', en: 'New Watch' },
  tabActiveWatches: { zh: '活跃监听', en: 'Active Watches' },
  tabWatchDownload: { zh: '监听下载', en: 'Watch Download' },
  tabWatchForward: { zh: '监听转发', en: 'Watch Forward' },
  tabDeferredQueue: { zh: '评论区延迟队列', en: 'Deferred Comments' },
  colType: { zh: '类型', en: 'Type' },
  colSourceChannel: { zh: '来源频道', en: 'Source Channel' },
  colTarget: { zh: '目标', en: 'Target' },
  colStats: { zh: '统计', en: 'Stats' },
  edit: { zh: '编辑', en: 'Edit' },
  emptyWatchesTitle: { zh: '还没有实时监听规则', en: 'No live watch rules yet' },
  emptyWatchesDesc: { zh: '点击右上角「新建监听」配置频道监听转发或监听下载。', en: 'Click "New Watch" to add a forwarding or download watch.' },
  watchEventStreamTitle: { zh: '监听事件流', en: 'Watch Event Stream' },
  watchDownloadTasksTitle: { zh: '监听下载任务', en: 'Watch Download Tasks' },
  deferredQueueTitle: { zh: '评论区延迟抓取队列', en: 'Deferred Comment Queue' },
  selectWatchHint: { zh: '请在左侧点击选择一条监听规则', en: 'Select a watch rule on the left' },
  selectWatchEventsHint: { zh: '点击左侧任意监听行查看实时转发事件流', en: 'Select a watch rule on the left to inspect events' },
  filterSuccess: { zh: '成功', en: 'Success' },
  filterSkipped: { zh: '跳过', en: 'Skipped' },

  // Media & Archive
  mediaSubtitle: {
    zh: '本地媒体扫描清理、失败项重试、下载记录与 PikPak 作者归档整理',
    en: 'Scan and clean local media, retry failures, review records, and organize PikPak archives.',
  },
  tabMediaManage: { zh: '媒体管理与失败重试', en: 'Media & Retry' },
  tabDownloadRecords: { zh: '下载记录', en: 'Download Records' },
  tabPikpakArchive: { zh: 'PikPak 归档整理', en: 'PikPak Author Archive' },

  // Logs
  logsSubtitle: {
    zh: '结构化运行日志、失败归档行内重试与一键导出诊断包',
    en: 'Structured runtime logs, inline archive retry, and diagnostic bundle export.',
  },
  logsCopyPage: { zh: '复制本页', en: 'Copy Page' },
  logsDownload: { zh: '下载日志', en: 'Download Logs' },
  logsExportDiag: { zh: '导出诊断包', en: 'Export Diagnostics' },
  logsCategoryLabel: { zh: '日志类别', en: 'Log category' },
  logsAllCategories: { zh: '全部类别', en: 'All categories' },
  logsTodayOnly: { zh: '仅今天', en: 'Today only' },
  logsSseFollow: { zh: 'SSE 实时跟随', en: 'SSE Auto-follow' },

  // Settings
  settingsSubtitle: {
    zh: '分组管理路径、并发、PikPak 多账号与过滤策略',
    en: 'Configure paths, concurrency, PikPak accounts, and filtering policies.',
  },
  resetChanges: { zh: '重置修改', en: 'Reset Changes' },
  saveSettings: { zh: '保存设置', en: 'Save Settings' },
  groupGeneral: { zh: '常规与路径', en: 'General & Paths' },
  groupConcurrency: { zh: '并发与深链取片', en: 'Concurrency & Deep Link' },
  groupPikpak: { zh: 'PikPak 多账号与归档', en: 'PikPak Accounts & Archive' },
  groupFilter: { zh: '消息过滤规则', en: 'Message Filters' },
  groupSecurity: { zh: '安全凭证与导出', en: 'Credentials & Backup' },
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
  t: (k, f) => DICT[k]?.zh ?? f ?? k,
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
