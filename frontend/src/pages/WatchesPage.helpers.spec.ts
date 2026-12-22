import { describe, expect, it, vi } from 'vitest';
import {
  PartialWatchCreateError,
  buildWatchPayload,
  createWatchesOneByOne,
  formatTopicIdsFormValue,
  mediaTypesPayload,
  mediaTypesState,
  normalizeCommentDelayFormValue,
  parseTopicIdsInput,
  preservedWatchFields,
  hydrateWatchMediaTypes,
  validateCommentDelay,
  validateTopicIds,
  validateWatchForm,
  watchDisplayCounts,
  watchForwardStatLabels,
  watchMediaTypeOptions,
} from './WatchesPage.helpers';

describe('Watches page helpers', () => {
  it('reads media type options from settings model options', () => {
    const options = watchMediaTypeOptions({
      message_filter_media_types: [
        { value: 'video', label: 'Video' },
        { value: 'photo', label: 'Photo' },
      ],
    });
    expect(options).toEqual([
      { value: 'video', label: 'Video' },
      { value: 'photo', label: 'Photo' },
    ]);
  });

  it('preserves an inherited allowlist and explicit overrides', () => {
    const state = mediaTypesState({ video: true, photo: false }, ['video', 'photo', 'audio']);
    expect(mediaTypesPayload(state)).toEqual({ video: true, photo: false, audio: false });
    expect(mediaTypesPayload(mediaTypesState(null, ['video', 'photo']))).toBeNull();
    expect(mediaTypesPayload(mediaTypesState({ use_global: true }, ['video']))).toBeNull();
  });

  it('keeps unknown existing override keys when editing', () => {
    const state = mediaTypesState({ video: true, custom_future: true }, ['video', 'photo']);
    expect(state.hasUnknownKeys).toBe(true);
    expect(mediaTypesPayload(state)).toEqual({ video: true, photo: false, custom_future: true });
  });

  it('serializes title source and media types on forward and download payloads', () => {
    const forward = buildWatchPayload({
      formType: 'forward',
      sourceLink: 'https://t.me/a',
      sourceLinks: ['https://t.me/a'],
      targetLink: 'https://t.me/b',
      includeComment: true,
      resolveDeepLink: true,
      archiveByAuthor: true,
      archiveTitleSource: 'hashtag',
      commentDelay: '15',
      mediaTypes: mediaTypesState({ video: true, photo: false }, ['video', 'photo']),
    });
    expect(forward).toMatchObject({
      type: 'forward',
      target_link: 'https://t.me/b',
      include_comment: true,
      resolve_deep_link: true,
      archive_by_author: true,
      archive_title_source: 'hashtag',
      comment_delay_minutes: 15,
      media_types: { video: true, photo: false },
    });

    const download = buildWatchPayload({
      formType: 'download',
      sourceLink: 'https://t.me/a',
      sourceLinks: ['https://t.me/a'],
      targetLink: 'ignored',
      includeComment: true,
      resolveDeepLink: true,
      archiveByAuthor: true,
      archiveTitleSource: 'body',
      commentDelay: '',
      mediaTypes: mediaTypesState(null, ['video']),
    });
    expect(download).toEqual({
      type: 'download',
      source_link: 'https://t.me/a',
      source_links: ['https://t.me/a'],
      archive_by_author: true,
      archive_title_source: 'body',
      media_types: null,
    });
  });

  it('uses real watch count fields for forward and download watches', () => {
    expect(
      watchDisplayCounts({ type: 'forward', today_count: 3, event_count: 12, deferred_comment_count: 2 }),
    ).toEqual({ primary: '今日 3 / 共 12', detail: '延迟评论 2' });
    expect(
      watchDisplayCounts({ type: 'download', download_queue_count: 2, download_completed_count: 5 }),
    ).toEqual({ primary: '队列 2', detail: '已完成 5' });
    expect(watchForwardStatLabels({ today_count: 3, event_count: 12 })).toEqual({
      todayLabel: '今日 3',
      totalLabel: '共 12',
    });
    expect(watchForwardStatLabels({ today_count: 0, event_count: 5 }, 'en')).toEqual({
      todayLabel: 'Today 0',
      totalLabel: 'Total 5',
    });
  });

  it('preserves an existing watch override when no picker options are loaded yet', () => {
    const preserved = preservedWatchFields({
      archive_title_source: 'hashtag',
      media_types: { video: true, photo: false, future_type: true },
    });
    expect(preserved.archiveTitleSource).toBe('hashtag');
    expect(mediaTypesPayload(preserved.mediaTypes)).toEqual({
      video: true,
      photo: false,
      future_type: true,
    });
  });

  it('recomputes unknown-key hint after hydrating picker options', () => {
    const preserved = preservedWatchFields({
      media_types: { video: true, photo: false, future_type: true },
    });
    const hydrated = hydrateWatchMediaTypes(preserved.mediaTypes, ['video', 'photo', 'audio']);
    expect(hydrated.hasUnknownKeys).toBe(true);
    expect(hydrated.explicit).toMatchObject({ audio: false, future_type: true });
    const knownOnly = hydrateWatchMediaTypes(
      preservedWatchFields({ media_types: { video: true, photo: false } }).mediaTypes,
      ['video', 'photo', 'audio'],
    );
    expect(knownOnly.hasUnknownKeys).toBe(false);
    expect(mediaTypesPayload(knownOnly)).toEqual({ video: true, photo: false, audio: false });
  });

  it('distinguishes inherited null comment delay from an explicit delay', () => {
    expect(normalizeCommentDelayFormValue(null)).toBe('');
    expect(normalizeCommentDelayFormValue(15)).toBe('15');
    expect(validateCommentDelay('', true)).toBeNull();
    expect(validateCommentDelay('15', true)).toBeNull();
    expect(validateCommentDelay('1.5', true)).toContain('整数');
    expect(validateWatchForm('forward', 'https://t.me/a', '')).toContain('目标');
  });

  it('reports partial multi-source watch creation with failed source', async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({ watches: [{}] })
      .mockRejectedValueOnce(new Error('watch_already_exists'));
    await expect(
      createWatchesOneByOne(
        { type: 'forward', source_links: ['https://t.me/a', 'https://t.me/b'], target_link: 'https://t.me/c' },
        ['https://t.me/a', 'https://t.me/b'],
        post,
      ),
    ).rejects.toMatchObject({
      name: 'PartialWatchCreateError',
      created: 1,
      total: 2,
      failedSource: 'https://t.me/b',
    } satisfies Partial<PartialWatchCreateError>);
    expect(post).toHaveBeenNthCalledWith(1, {
      type: 'forward',
      target_link: 'https://t.me/c',
      source_link: 'https://t.me/a',
    });
  });

  it('parses, validates, formats, and serializes watch topic_ids', () => {
    expect(parseTopicIdsInput('')).toBeNull();
    expect(parseTopicIdsInput('20, 10, 20')).toEqual([10, 20]);
    expect(parseTopicIdsInput('1 2，3')).toEqual([1, 2, 3]);
    expect(parseTopicIdsInput('abc')).toBeNull();
    expect(parseTopicIdsInput('0')).toBeNull();
    expect(validateTopicIds('10, 20')).toBeNull();
    expect(validateTopicIds('10, bad')).toContain('正整数');
    expect(formatTopicIdsFormValue([10, 20])).toBe('10, 20');
    expect(formatTopicIdsFormValue(null)).toBe('');

    const payload = buildWatchPayload({
      formType: 'forward',
      sourceLink: 'https://t.me/a',
      sourceLinks: ['https://t.me/a'],
      targetLink: 'https://t.me/b',
      includeComment: false,
      resolveDeepLink: false,
      archiveByAuthor: false,
      archiveTitleSource: 'auto',
      commentDelay: '',
      mediaTypes: mediaTypesState(null, ['video']),
      topicIds: '20, 10',
    });
    expect(payload.topic_ids).toEqual([10, 20]);
  });
});
