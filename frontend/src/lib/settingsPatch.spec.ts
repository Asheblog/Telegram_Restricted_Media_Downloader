import { describe, expect, it } from 'vitest';
import {
  buildSettingsPatch,
  getSettingValue,
  isSecretConfigured,
  isSanitizedSecret,
  setSettingPath,
} from './settingsPatch';

describe('settingsPatch helpers', () => {
  const sample = {
    user: {
      save_directory: '/app/downloads',
      api_id: '12345',
      api_hash: { configured: true, value: '' },
      bot_token: { configured: false, value: '' },
      max_tasks: { download: 2, upload: 1 },
    },
    global: {
      upload: { delete: true, pending_limit: 3 },
      message_filter: { keywords: { enabled: true, words: ['广告', '推广'] } },
    },
  };

  it('reads nested values and unwraps sanitized secrets', () => {
    expect(getSettingValue(sample, 'user.save_directory', '')).toBe('/app/downloads');
    expect(getSettingValue(sample, 'user.api_hash', '')).toBe('');
    expect(getSettingValue(sample, 'global.upload.pending_limit', 0)).toBe(3);
    expect(isSecretConfigured(sample, 'user.api_hash')).toBe(true);
    expect(isSecretConfigured(sample, 'user.bot_token')).toBe(false);
    expect(isSanitizedSecret(sample.user.api_hash)).toBe(true);
    expect(isSanitizedSecret('plain')).toBe(false);
  });

  it('sets nested paths immutably', () => {
    const next = setSettingPath(sample, 'global.message_filter.keywords.enabled', false);
    expect(getSettingValue(next, 'global.message_filter.keywords.enabled', true)).toBe(false);
    expect(getSettingValue(sample, 'global.message_filter.keywords.enabled', true)).toBe(true);
  });

  it('builds nested { user, global } patch and skips unchanged/blank secrets', () => {
    const draft = setSettingPath(sample, 'global.upload.delete', false);
    const draft2 = setSettingPath(draft, 'user.api_hash', '');
    const draft3 = setSettingPath(draft2, 'user.bot_token', '999:NEW_TOKEN');
    const patch = buildSettingsPatch(
      draft3,
      ['global.upload.delete', 'user.api_hash', 'user.bot_token'],
      sample,
    );
    expect(patch).toEqual({
      global: { upload: { delete: false } },
      user: { bot_token: '999:NEW_TOKEN' },
    });
  });

  it('omits sanitized secret objects if still untouched in draft', () => {
    const patch = buildSettingsPatch(
      sample,
      ['user.api_hash', 'global.upload.pending_limit'],
      sample,
    );
    expect(patch).toEqual({
      global: { upload: { pending_limit: 3 } },
    });
  });
});
