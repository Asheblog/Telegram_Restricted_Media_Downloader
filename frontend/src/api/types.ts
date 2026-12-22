// TypeScript contracts matching TRMD WebUI REST API responses.

export type TransferStatusStr =
  | 'pending'
  | 'running'
  | 'pausing'
  | 'paused'
  | 'success'
  | 'failure'
  | 'skipped';

export interface TaskSummaryCounts {
  total_tasks: number;
  completed_tasks: number;
  running_tasks: number;
  failed_tasks: number;
  pending_tasks: number;
  paused_tasks: number;
  failed_items: number;
}

export interface WatchInlineTaskCounts {
  total: number;
  active: number;
  running: number;
  pending: number;
  paused: number;
  completed: number;
  failed: number;
}

export interface DiskMetrics {
  temp_used_bytes?: number;
  temp_budget_bytes?: number;
  save_used_bytes?: number;
  save_budget_bytes?: number;
  temp_percent?: number;
  save_percent?: number;
  [key: string]: unknown;
}

export interface TaskModel {
  id: number;
  title: string;
  source_link: string;
  target_link: string;
  target_profile: string;
  start_id: number | null;
  end_id: number | null;
  topic_ids?: number[] | null;
  include_comment: boolean;
  resolve_deep_link: boolean;
  archive_by_author: boolean;
  archive_title_source: string;
  execution_mode: string;
  watch_id: string | null;
  status: TransferStatusStr;
  total_items: number;
  completed_items: number;
  failed_items: number;
  success_items: number;
  skipped_items: number;
  running_items: number;
  pending_items: number;
  terminal_items: number;
  progress_percent: number;
  display_file_name: string;
  error_message: string;
  assignment_completed: boolean;
  created_at: string | null;
  updated_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  can_pause: boolean;
  can_resume: boolean;
  can_retry: boolean;
  can_delete: boolean;
  active_file_name?: string;
  active_item_id?: number | null;
  active_phase?: string;
  active_progress_current?: number;
  active_progress_total?: number;
  active_progress_percent?: number;
  active_speed_bps?: number;
  download_current?: number;
  download_total?: number;
  download_speed_bps?: number;
  upload_current?: number;
  upload_total?: number;
  upload_speed_bps?: number;
  [key: string]: unknown;
}

export interface TasksResponse {
  tasks: TaskModel[];
  task_stats: TaskSummaryCounts;
  watch_inline_active_tasks?: TaskModel[];
  watch_inline_stats?: WatchInlineTaskCounts;
  metrics?: Record<string, number>;
}

export interface WatchInlineTasksResponse {
  tasks: TaskModel[];
  counts: WatchInlineTaskCounts;
}

export interface TaskItemModel {
  id: number;
  task_id: number;
  source_chat_id?: string;
  source_message_id?: number;
  source_link?: string;
  target_link?: string;
  media_type?: string;
  file_name?: string;
  file_size?: number;
  local_path?: string;
  temp_path?: string;
  phase?: string;
  status: string;
  download_current?: number;
  download_total?: number;
  download_speed_bps?: number;
  upload_current?: number;
  upload_total?: number;
  upload_speed_bps?: number;
  active_phase?: string;
  active_progress_current?: number;
  active_progress_total?: number;
  active_progress_percent?: number;
  active_speed_bps?: number;
  error_message?: string;
  archive_status?: string;
  archive_error?: string;
  archive_path?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface TaskEventModel {
  id: number;
  task_id: number;
  level: string;
  message: string;
  created_at: string;
}

export interface TaskDetailResponse {
  task: TaskModel;
  summary?: Record<string, number>;
  items?: TaskItemModel[];
  events?: TaskEventModel[];
  items_total?: number;
  events_total?: number;
}

export interface WatchModel {
  id: string;
  type: 'forward' | 'download' | string;
  source_link: string;
  target_link?: string;
  include_comment?: boolean;
  resolve_deep_link?: boolean;
  archive_by_author?: boolean;
  archive_title_source?: string;
  comment_delay_minutes?: number | null;
  media_types?: string[] | null;
  topic_ids?: number[] | null;
  status: string;
  error_message?: string | null;
  created_at?: string;
  updated_at?: string;
  download_count?: number;
  download_today_count?: number;
  download_total_count?: number;
  download_success_count?: number;
  download_failed_count?: number;
  today_count?: number;
  event_count?: number;
  deferred_comment_count?: number;
  download_queue_count?: number;
  download_completed_count?: number;
  [key: string]: unknown;
}

export interface WatchEventModel {
  id: number;
  watch_id: string;
  source_chat_id?: string;
  source_message_id?: number;
  target_link?: string;
  status: string;
  message: string;
  created_at: string;
}

export interface WatchEventsResponse {
  events: WatchEventModel[];
  total: number;
  today_only?: boolean;
  status_counts?: Record<string, number>;
}

export interface WatchDownloadTasksResponse {
  watch_id: string;
  tasks: TaskModel[];
  stats?: Record<string, number>;
}

export interface DeferredCaptureModel {
  id: number;
  watch_id: string;
  source_chat_id: string;
  source_message_id: number;
  target_link: string;
  due_at: number;
  status: string;
  error_message?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface StatisticsChannelRow {
  channel: string;
  success: number;
  failure: number;
  skip: number;
  total: number;
  success_rate: number;
  is_other?: boolean;
}

export interface StatisticsResponse {
  tables: { channel: { available: boolean; rows: number } };
  summary: {
    channels: number;
    downloads_total: number;
    success_rate: number;
    failure_count: number;
    skip_count: number;
    issue_count: number;
    window_days: number;
  };
  channels: StatisticsChannelRow[];
  chart_by_channel: StatisticsChannelRow[];
  operations?: OperationModel[];
}

export interface OperationModel {
  id?: string;
  kind?: string;
  status?: string;
  detail?: string;
  error?: string;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface DownloadRecordModel {
  id: number;
  source_chat_id: string;
  source_message_id: number;
  source_link?: string;
  media_type?: string;
  local_path: string;
  file_size?: number;
  file_name?: string;
  downloaded_at: string;
  updated_at: string;
}

export interface DownloadRecordsResponse {
  records: DownloadRecordModel[];
  total: number;
  limit: number;
  offset: number;
}

export interface SystemLogModel {
  id: number;
  trace_id?: string | null;
  category: string;
  level: string;
  stage: string;
  watch_id?: string | null;
  source_chat_id?: string | null;
  source_message_id?: number | null;
  target_link?: string | null;
  message: string;
  details?: string | Record<string, unknown> | null;
  created_at: string;
}

export interface SystemLogsResponse {
  logs: SystemLogModel[];
  total: number;
}

export interface SettingsPayload {
  settings: Record<string, unknown>;
  schema: Record<string, unknown>;
  settings_model?: Record<string, unknown>;
  version?: string;
  build_info?: {
    version: string;
    commit: string;
    build_time: string;
  };
}

export interface SetupStatusResponse {
  ready: boolean;
  wizard_active: boolean;
  current_step: 'api' | 'telegram' | 'rclone' | 'bot' | 'done';
  steps: {
    api: { done: boolean };
    telegram: { done: boolean };
    rclone: { done: boolean; remote: string };
    bot: { done: boolean };
  };
}

export interface RcloneTestResponse {
  probe: { ok: boolean; message: string };
  status: SetupStatusResponse;
}

export interface AuthStatusResponse {
  step: string;
  message?: string;
  hint?: string;
  code_type?: string;
  error?: string | null;
  user?: string | null;
  qr_image?: string;
  auth_mode?: 'phone' | 'qr' | string;
  qr_expires_at?: number | null;
}

export interface PikPakAccountModel {
  remote: string;
  username?: string;
  active?: boolean;
  missing?: boolean;
  [key: string]: unknown;
}

export interface PikPakAccountsResponse {
  accounts: PikPakAccountModel[];
  active: string;
  limit: number;
  remotes: string[];
  rclone_error: string;
}

export interface ArchiveAuthorChannel {
  channel_folder: string;
  folder_name?: string;
  total_files?: number;
  [key: string]: unknown;
}

export interface ArchiveAuthorJob {
  job_id?: string;
  id?: string;
  kind?: string;
  channel_folder?: string;
  status?: string;
  phase?: string;
  current_count?: number;
  total_count?: number;
  percent?: number;
  message?: string;
  error?: string | null;
  result?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ArchivePlanMove {
  source_message_id?: number;
  author?: string;
  recognized?: boolean;
  original_path?: string;
  target_path?: string;
  action?: string;
  reason?: string;
  [key: string]: unknown;
}
