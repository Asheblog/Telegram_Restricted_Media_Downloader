// Client-side route mapping preserving all legacy SPA paths.
export type ViewKey =
  | 'overview'
  | 'transfers'
  | 'watches'
  | 'downloads-uploads'
  | 'statistics'
  | 'records'
  | 'media'
  | 'archive-organize'
  | 'system-logs'
  | 'settings'
  | 'profile';

export const VIEW_PATHS: Record<ViewKey, string> = {
  overview: '/',
  transfers: '/transfers',
  watches: '/watches',
  'downloads-uploads': '/downloads-uploads',
  statistics: '/statistics',
  records: '/records',
  media: '/media',
  'archive-organize': '/archive-organize',
  'system-logs': '/system-logs',
  settings: '/settings',
  profile: '/profile',
};

export const PATH_TO_VIEW: Record<string, ViewKey> = {
  '/': 'overview',
  '/index.html': 'overview',
  '/overview': 'overview',
  '/transfers': 'transfers',
  '/watches': 'watches',
  '/downloads-uploads': 'downloads-uploads',
  '/statistics': 'statistics',
  '/records': 'records',
  '/media': 'media',
  '/archive-organize': 'archive-organize',
  '/system-logs': 'system-logs',
  '/settings': 'settings',
  '/profile': 'profile',
};

export function viewFromPath(pathname: string): ViewKey {
  const norm = (pathname || '/').replace(/\/+$/, '') || '/';
  return PATH_TO_VIEW[norm] ?? 'overview';
}

export function pathFromView(view: ViewKey): string {
  return VIEW_PATHS[view] ?? '/';
}

export function workspaceForView(view: ViewKey): 'overview' | 'transfers' | 'watches' | 'media-archive' | 'logs' | 'settings' {
  switch (view) {
    case 'overview':
    case 'statistics':
      return 'overview';
    case 'transfers':
    case 'downloads-uploads':
      return 'transfers';
    case 'watches':
      return 'watches';
    case 'media':
    case 'records':
    case 'archive-organize':
      return 'media-archive';
    case 'system-logs':
      return 'logs';
    case 'settings':
    case 'profile':
      return 'settings';
  }
}
