# coding=UTF-8
"""MessageFilter 单元测试"""

import unittest
import datetime
from unittest.mock import MagicMock

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()

from module.core.filter import MessageFilter


def make_message(**kwargs):
    """创建模拟的 pyrogram Message 对象。"""
    msg = MagicMock()
    msg.date = kwargs.get('date', datetime.datetime(2024, 6, 15, 12, 0, 0))
    msg.text = kwargs.get('text', None)
    msg.caption = kwargs.get('caption', None)
    for media_type in MessageFilter.MEDIA_TYPES:
        setattr(msg, media_type, kwargs.get(media_type, None))
    return msg


class MessageFilterTestCase(unittest.TestCase):

    # ── 总开关 ──

    def test_disabled_filter_passes_everything(self):
        f = MessageFilter({'enabled': False})
        msg = make_message()
        self.assertTrue(f.should_pass(msg))

    def test_default_config_passes_everything(self):
        f = MessageFilter({})
        msg = make_message(video=True)
        self.assertTrue(f.should_pass(msg))

    # ── 媒体类型过滤 ──

    def test_media_type_passes_when_type_enabled(self):
        f = MessageFilter({'media_types': {'video': True, 'photo': False, 'audio': False,
                                           'document': False, 'voice': False, 'text': False,
                                           'animation': False, 'video_note': False}})
        msg = make_message(video=True)
        self.assertTrue(f.should_pass(msg))

    def test_media_type_blocks_when_type_disabled(self):
        f = MessageFilter({'media_types': {'video': False, 'photo': True, 'audio': False,
                                           'document': False, 'voice': False, 'text': False,
                                           'animation': False, 'video_note': False}})
        msg = make_message(video=True)
        self.assertFalse(f.should_pass(msg))

    def test_text_message_passes_when_text_enabled(self):
        f = MessageFilter({'media_types': {'video': False, 'photo': False, 'audio': False,
                                           'document': False, 'voice': False, 'text': True,
                                           'animation': False, 'video_note': False}})
        msg = make_message(text="hello")
        self.assertTrue(f.should_pass(msg))

    def test_message_without_any_media_blocked(self):
        f = MessageFilter({'media_types': {'video': True, 'photo': True, 'audio': False,
                                           'document': False, 'voice': False, 'text': False,
                                           'animation': False, 'video_note': False}})
        msg = make_message()  # no media attributes
        self.assertFalse(f.should_pass(msg))

    # ── 日期范围过滤 ──

    def test_date_range_disabled_passes(self):
        f = MessageFilter({'date_range': {'enabled': False, 'start_date': None, 'end_date': None}})
        msg = make_message(date=datetime.datetime(2024, 1, 1))
        self.assertTrue(f.should_pass(msg))

    def test_date_range_start_only(self):
        start_ts = datetime.datetime(2024, 6, 1).timestamp()
        f = MessageFilter({'date_range': {'enabled': True, 'start_date': start_ts, 'end_date': None}})
        msg_before = make_message(date=datetime.datetime(2024, 5, 1))
        msg_after = make_message(date=datetime.datetime(2024, 7, 1))
        self.assertFalse(f.should_pass(msg_before))
        self.assertTrue(f.should_pass(msg_after))

    def test_date_range_end_only(self):
        end_ts = datetime.datetime(2024, 6, 1).timestamp()
        f = MessageFilter({'date_range': {'enabled': True, 'start_date': None, 'end_date': end_ts}})
        msg_before = make_message(date=datetime.datetime(2024, 5, 1))
        msg_after = make_message(date=datetime.datetime(2024, 7, 1))
        self.assertTrue(f.should_pass(msg_before))
        self.assertFalse(f.should_pass(msg_after))

    def test_date_range_both(self):
        start_ts = datetime.datetime(2024, 1, 1).timestamp()
        end_ts = datetime.datetime(2024, 6, 1).timestamp()
        f = MessageFilter({'date_range': {'enabled': True, 'start_date': start_ts, 'end_date': end_ts}})
        msg_in = make_message(date=datetime.datetime(2024, 3, 15))
        msg_out = make_message(date=datetime.datetime(2024, 7, 1))
        self.assertTrue(f.should_pass(msg_in))
        self.assertFalse(f.should_pass(msg_out))

    # ── 关键词过滤 ──

    def test_keywords_disabled_passes(self):
        f = MessageFilter({'keywords': {'enabled': False, 'words': ['test']}})
        msg = make_message(text="hello world")
        self.assertTrue(f.should_pass(msg))

    def test_keywords_empty_list_passes(self):
        f = MessageFilter({'keywords': {'enabled': True, 'words': []}})
        msg = make_message(text="hello world")
        self.assertTrue(f.should_pass(msg))

    def test_keywords_match_in_text(self):
        """包含关键词的消息应被拦截（黑名单模式）。"""
        f = MessageFilter({'keywords': {'enabled': True, 'words': ['电影', 'music']}})
        msg = make_message(text="好看的电影推荐")
        self.assertFalse(f.should_pass(msg))

    def test_keywords_match_in_caption(self):
        """标题包含关键词的消息应被拦截（黑名单模式）。"""
        f = MessageFilter({'keywords': {'enabled': True, 'words': ['music']}})
        msg = make_message(caption="best music album")
        self.assertFalse(f.should_pass(msg))

    def test_keywords_match_in_media_file_name(self):
        """媒体文件名含关键词时应拦截（与归档标题面一致）。"""
        from types import SimpleNamespace

        f = MessageFilter({
            'enabled': True,
            'media_types': {t: True for t in MessageFilter.MEDIA_TYPES},
            'keywords': {'enabled': True, 'words': ['免税烟', '同城约炮']},
        })
        msg = make_message(document=SimpleNamespace(file_name='免税烟、云霄烟.mp4'))
        self.assertFalse(f.should_pass(msg))
        self.assertEqual('命中过滤关键词: 免税烟', f.get_reject_reason(msg))

    def test_keywords_match_in_inherited_album_title(self):
        """相册继承标题含关键词时应拦截。"""
        from types import SimpleNamespace

        f = MessageFilter({
            'enabled': True,
            'media_types': {t: True for t in MessageFilter.MEDIA_TYPES},
            'keywords': {'enabled': True, 'words': ['同城约炮']},
        })
        msg = make_message(video=SimpleNamespace(file_name='clip.mp4'))
        msg._trmd_source_title = '‼️同城约炮新人必读'
        self.assertFalse(f.should_pass(msg))
        self.assertEqual('命中过滤关键词: 同城约炮', f.get_reject_reason(msg))

    def test_keywords_match_in_web_page_title(self):
        """web_page.title 含关键词时应拦截。"""
        from types import SimpleNamespace

        f = MessageFilter({
            'enabled': True,
            'media_types': {t: True for t in MessageFilter.MEDIA_TYPES},
            'keywords': {'enabled': True, 'words': ['会员']},
        })
        msg = make_message(text='点击查看')
        msg.web_page = SimpleNamespace(title='无码中文字幕会员群')
        self.assertFalse(f.should_pass(msg))
        self.assertEqual('命中过滤关键词: 会员', f.get_reject_reason(msg))

    def test_keywords_case_insensitive(self):
        """大小写不敏感的排除匹配。"""
        f = MessageFilter({'keywords': {'enabled': True, 'words': ['MUSIC']}})
        msg = make_message(text="Music is great")
        self.assertFalse(f.should_pass(msg))

    def test_keywords_no_match(self):
        """不包含关键词的消息应放行（黑名单模式）。"""
        f = MessageFilter({'keywords': {'enabled': True, 'words': ['电影']}})
        msg = make_message(text="today's weather")
        self.assertTrue(f.should_pass(msg))

    def test_get_reject_reason_for_keyword(self):
        f = MessageFilter({'keywords': {'enabled': True, 'words': ['电影']}})
        msg = make_message(text='好看的电影推荐')
        self.assertEqual('命中过滤关键词: 电影', f.get_reject_reason(msg))

    def test_get_reject_reason_none_when_passed(self):
        f = MessageFilter({'keywords': {'enabled': True, 'words': ['电影']}})
        msg = make_message(text='today weather')
        self.assertIsNone(f.get_reject_reason(msg))

    # ── AND 组合逻辑 ──

    def test_all_filters_must_pass(self):
        start_ts = datetime.datetime(2024, 1, 1).timestamp()
        f = MessageFilter({
            'media_types': {'video': True, 'photo': False, 'audio': False,
                            'document': False, 'voice': False, 'text': False,
                            'animation': False, 'video_note': False},
            'date_range': {'enabled': True, 'start_date': start_ts, 'end_date': None},
            'keywords': {'enabled': True, 'words': ['电影']}
        })
        # 关键词匹配 → 应被拦截（黑名单模式）
        msg_blocked_by_kw = make_message(
            video=True,
            date=datetime.datetime(2024, 6, 15),
            caption="好看的电影"
        )
        self.assertFalse(f.should_pass(msg_blocked_by_kw))

        # type不满足 → 拦截
        msg_fail_type = make_message(
            photo=True,
            date=datetime.datetime(2024, 6, 15),
            caption="好看的电影"
        )
        self.assertFalse(f.should_pass(msg_fail_type))

        # 不含关键词 + type=video + date ok → 全部通过
        msg_pass = make_message(
            video=True,
            date=datetime.datetime(2024, 6, 15),
            text="今天天气不错"
        )
        self.assertTrue(f.should_pass(msg_pass))

    # ── 兼容静态方法 ──

    def test_static_date_range(self):
        msg = make_message(date=datetime.datetime(2024, 6, 15))
        start = datetime.datetime(2024, 1, 1).timestamp()
        end = datetime.datetime(2024, 12, 31).timestamp()
        self.assertTrue(MessageFilter.date_range(msg, start, end))
        self.assertFalse(MessageFilter.date_range(msg, end, None))

    def test_static_dtype(self):
        msg = make_message(video=True)
        self.assertTrue(MessageFilter.dtype(msg, {'video': True, 'photo': False}))
        self.assertFalse(MessageFilter.dtype(msg, {'video': False, 'photo': True}))

    def test_static_keyword_filter(self):
        msg = make_message(text="hello world")
        self.assertTrue(MessageFilter.keyword_filter(msg, ['hello']))
        self.assertFalse(MessageFilter.keyword_filter(msg, ['goodbye']))
        self.assertTrue(MessageFilter.keyword_filter(msg, None))
        self.assertTrue(MessageFilter.keyword_filter(msg, []))


if __name__ == '__main__':
    unittest.main()
