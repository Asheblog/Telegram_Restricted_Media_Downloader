import { describe, expect, it } from 'vitest';
import {
  compactSourceLink,
  formatBytes,
  formatPhoneHint,
  formatSpeed,
  safeJsonPretty,
} from './format';
import { pathFromView, viewFromPath, workspaceForView } from './routes';

describe('format utilities', () => {
  it('formats bytes with readable units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.50 MB');
  });

  it('formats download speeds', () => {
    expect(formatSpeed(0)).toBe('0 B/s');
    expect(formatSpeed(1024 * 1024)).toBe('1.00 MB/s');
  });

  it('strips protocol from compact source links', () => {
    expect(compactSourceLink('https://t.me/huangyeguang/2601')).toBe('t.me/huangyeguang/2601');
    expect(compactSourceLink('')).toBe('—');
  });

  it('pretty-prints JSON strings safely', () => {
    expect(safeJsonPretty('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(safeJsonPretty('plain text')).toBe('plain text');
  });

  it('validates international phone numbers with + prefix', () => {
    expect(formatPhoneHint('').valid).toBe(false);
    expect(formatPhoneHint('447911123456').valid).toBe(false);
    expect(formatPhoneHint('+44 7911 123456').valid).toBe(false);
    expect(formatPhoneHint('+447911123456').valid).toBe(true);
  });
});

describe('route helpers', () => {
  it('maps legacy SPA paths to views and workspaces', () => {
    expect(viewFromPath('/')).toBe('overview');
    expect(viewFromPath('/watches/')).toBe('watches');
    expect(viewFromPath('/archive-organize')).toBe('archive-organize');
    expect(pathFromView('media')).toBe('/media');
    expect(workspaceForView('records')).toBe('media-archive');
    expect(workspaceForView('system-logs')).toBe('logs');
  });
});
