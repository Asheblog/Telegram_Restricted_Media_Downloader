# coding=UTF-8
"""Forum topic_ids runtime wiring regression tests."""
import asyncio
import pathlib
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
sys.argv = [sys.argv[0]]

from module.persistence.transfer_store import TransferStatus, TransferStore
from module.core.message_filter_factory import build_runtime_message_filter
from module.transfer.live_transfer import LiveTransferService
from module.transfer.live_watch import LiveWatchManager
from module.transfer.runner import WebTransferRunner
from module.transfer.watch_applicator import LiveWatchApplicator


ROOT = pathlib.Path(__file__).resolve().parents[1]


def _forum_message(message_id, thread_id=None, *, chat_id=-100123, topic_id=None):
    topic = SimpleNamespace(id=topic_id) if topic_id is not None else None
    return SimpleNamespace(
        id=message_id,
        link=f"https://t.me/c/{abs(chat_id) - 100}/{thread_id or 1}/{message_id}",
        message_thread_id=thread_id,
        topic=topic,
        chat=SimpleNamespace(id=chat_id, is_forum=True),
        media_group_id=None,
        empty=False,
    )


class RealKurigramTopicFieldsCase(unittest.TestCase):
    def test_real_kurigram_message_topic_is_recognized(self):
        probe = r'''
import sys
sys.path.insert(0, ".")
import pyrogram
from pyrogram import types
from module.core.topic_filter import extract_message_topic_id, message_matches_topic_filter

chat = types.Chat(id=-100123, is_forum=True, type=pyrogram.enums.ChatType.SUPERGROUP)
topic_only = types.Message(id=1, chat=chat, topic=types.ForumTopic(id=42))
thread_only = types.Message(id=2, chat=chat, message_thread_id=42)
general = types.Message(id=3, chat=chat)
non_forum = types.Message(id=4, chat=types.Chat(id=-100456, is_forum=False))

assert extract_message_topic_id(topic_only) == 42, extract_message_topic_id(topic_only)
assert message_matches_topic_filter(topic_only, topic_ids=[42])
assert not message_matches_topic_filter(topic_only, topic_ids=[1])
assert extract_message_topic_id(thread_only) == 42
assert extract_message_topic_id(general) == 1
assert extract_message_topic_id(non_forum) is None
print("OK")
'''
        proc = subprocess.run(
            [sys.executable, "-c", probe],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        self.assertEqual(
            0,
            proc.returncode,
            f"real Kurigram topic field check failed: stdout={proc.stdout!r} stderr={proc.stderr!r}",
        )
        self.assertIn("OK", proc.stdout)


class TopicMessageFilterCase(unittest.TestCase):
    def test_allowlist_rejects_unlisted_and_accepts_listed_topic(self):
        from module.core.topic_filter import TopicMessageFilter

        flt = TopicMessageFilter(chat_id=-100123, topic_ids=[42])
        self.assertTrue(asyncio.run(flt(None, _forum_message(1, 42))))
        self.assertFalse(asyncio.run(flt(None, _forum_message(2, 20))))
        self.assertFalse(asyncio.run(flt(None, _forum_message(3, None, chat_id=-100999))))


class WatchApplicatorTopicCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.store = TransferStore(directory=self._tmp.name)
        self.manager = LiveWatchManager(transfer_store_getter=lambda: self.store)
        self.user = SimpleNamespace(
            handlers=[],
            add_handler=lambda h: self.user.handlers.append(h),
            remove_handler=lambda h: self.user.handlers.remove(h),
            get_chat=AsyncMock(return_value=SimpleNamespace(id=-100123, is_forum=True)),
        )
        self.host = SimpleNamespace(
            app=SimpleNamespace(client=object()),
            user=self.user,
            watch_manager=self.manager,
            listen_download_chat=self.manager.listen_download_chat,
            listen_forward_chat=self.manager.listen_forward_chat,
            web_pending_watches=self.manager.web_pending_watches,
            web_watch_handler_clients=self.manager.web_watch_handler_clients,
            download_watch_id=lambda link: f"download:{link}",
            forward_watch_id=lambda rule: f"forward:{rule}",
            listen_download=AsyncMock(),
            listen_forward=AsyncMock(),
        )
        self.applicator = LiveWatchApplicator(self.host)

    def tearDown(self):
        self.store.close()
        self._tmp.cleanup()

    def test_forward_rule_and_handler_carry_topic_ids(self):
        payload = {
            "watch_type": "forward",
            "source_link": "https://t.me/forum",
            "target_link": "https://t.me/target_a",
            "topic_ids": [42],
        }
        asyncio.run(self.applicator.apply_watch(payload))
        asyncio.run(self.applicator.apply_watch({**payload, "topic_ids": [43]}))

        rules = list(self.host.listen_forward_chat)
        self.assertEqual(2, len(rules))
        self.assertTrue(any("--topic-ids=42" in rule for rule in rules), rules)
        self.assertTrue(any("--topic-ids=43" in rule for rule in rules), rules)
        rule42 = next(rule for rule in rules if "--topic-ids=42" in rule)
        flt42 = self.host.listen_forward_chat[rule42].kwargs["filters"]
        self.assertTrue(asyncio.run(flt42(None, _forum_message(1, 42))))
        self.assertFalse(asyncio.run(flt42(None, _forum_message(2, 43))))

    def test_download_multi_topic_handlers_route_without_overwrite(self):
        self._assert_download_topic_routes([10], [20])

    def test_download_routes_by_link_topic_without_explicit_topic_ids(self):
        self._assert_download_topic_routes(None, None)

    def _assert_download_topic_routes(self, topics10, topics20):
        link10 = "https://t.me/c/123/10/100"
        link20 = "https://t.me/c/123/20/200"
        watch10 = f"download:{link10}"
        watch20 = f"download:{link20}"
        self.store.upsert_live_transfer_watch(
            watch_id=watch10, watch_type="download", source_link=link10,
            status=TransferStatus.RUNNING, topic_ids=topics10,
        )
        self.store.upsert_live_transfer_watch(
            watch_id=watch20, watch_type="download", source_link=link20,
            status=TransferStatus.RUNNING, topic_ids=topics20, media_types={"photo": True},
        )
        asyncio.run(self.applicator.apply_watch({
            "watch_type": "download", "source_link": link10, "topic_ids": topics10,
        }))
        asyncio.run(self.applicator.apply_watch({
            "watch_type": "download", "source_link": link20, "topic_ids": topics20,
        }))

        self.assertEqual(2, len(self.host.listen_download_chat))
        flt10 = self.host.listen_download_chat[link10].kwargs["filters"]
        flt20 = self.host.listen_download_chat[link20].kwargs["filters"]
        msg10 = _forum_message(100, 10)
        msg20 = _forum_message(200, 20)
        msg20.photo = msg20.live_photo = object()
        self.assertTrue(asyncio.run(flt10(None, msg10)))
        self.assertFalse(asyncio.run(flt10(None, msg20)))
        self.assertTrue(asyncio.run(flt20(None, msg20)))
        self.assertFalse(asyncio.run(flt20(None, msg10)))

        downloads = []
        download_types = []
        routed_watches = []

        async def fake_create_download_task(**kwargs):
            downloads.append(kwargs["message_ids"])
            download_types.append(kwargs.get("diy_download_type"))
            return {"status": "ok"}

        def watch_media_types(watch_id):
            routed_watches.append(watch_id)
            return self.store.get_live_transfer_watch(watch_id)["media_types"]

        service_host = SimpleNamespace(
            app=SimpleNamespace(client=object()),
            watch_manager=self.manager,
            transfer_store=self.store,
            create_download_task=fake_create_download_task,
            _message_chain_context=lambda message, watch_id=None: ("t", str(message.chat.id), message.id),
            _log_system_chain=lambda **kwargs: None,
            _record_watch_event=lambda *args, **kwargs: None,
            _watch_media_types_override=watch_media_types,
            runtime_message_filter=lambda override=None: (
                build_runtime_message_filter(media_types_override=override)
                if override is not None else SimpleNamespace(should_pass=lambda m: True)
            ),
        )
        service = LiveTransferService(host=service_host)
        asyncio.run(service.listen_download(object(), msg10))
        asyncio.run(service.listen_download(object(), msg20))
        asyncio.run(service.listen_download(object(), _forum_message(300, 30)))
        self.assertEqual([msg10.link, msg20.link], downloads)
        self.assertEqual([watch10, watch20], routed_watches)
        self.assertEqual([None, ["photo"]], download_types)

        self.assertTrue(self.manager.delete_watch(watch10))
        asyncio.run(service.listen_download(object(), msg20))
        self.assertEqual([msg10.link, msg20.link, msg20.link], downloads)

    def test_forward_filter_handles_real_kurigram_topic_only_message(self):
        payload = {
            "watch_type": "forward",
            "source_link": "https://t.me/forum",
            "target_link": "https://t.me/target_a",
            "topic_ids": [42],
        }
        asyncio.run(self.applicator.apply_watch(payload))
        rule = next(iter(self.host.listen_forward_chat))
        flt = self.host.listen_forward_chat[rule].kwargs["filters"]
        msg = _forum_message(9, None, topic_id=42)
        self.assertTrue(asyncio.run(flt(None, msg)))


class RunnerTopicCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.store = TransferStore(directory=self._tmp.name)

    def tearDown(self):
        self.store.close()
        self._tmp.cleanup()

    def _single_task(self, include_comment=False, topic_ids=(42,)):
        task_id = self.store.create_task(
            "https://t.me/forum", "https://t.me/pikpak_bot",
            include_comment=include_comment, topic_ids=list(topic_ids),
        )
        self.store.update_task(task_id, status=TransferStatus.RUNNING)
        return task_id

    def _single_host(self, message, *, transferred, comment_calls, skipped):
        def skip_topic(**kw):
            skipped.append(kw)
            return self.store.add_item(
                task_id=kw["task"]["id"],
                source_chat_id=kw["origin_chat_id"],
                source_message_id=getattr(kw["message"], "id", None),
                range_message_id=kw.get("range_message_id"),
                source_link=kw["source_link"],
                target_link="https://t.me/pikpak_bot",
                media_type="filtered",
                phase="skipped",
                status=TransferStatus.SKIPPED,
                error_message=kw["reject_reason"],
            )

        async def fake_transfer(**kwargs):
            transferred.append(kwargs["message"].id)
            return False

        async def fake_comments(**kwargs):
            comment_calls.append(kwargs)
            return (0, 0)

        return SimpleNamespace(
            transfer_store=self.store,
            web_task_manager=None,
            uploader=object(),
            app=SimpleNamespace(client=SimpleNamespace()),
            parse_web_transfer_link=AsyncMock(
                side_effect=[{"chat_id": -100123}, {"chat_id": -100456}]
            ),
            get_web_transfer_single_message=AsyncMock(return_value=message),
            find_resumable_transfer_item=lambda *args, **kwargs: None,
            wait_between_transfer_messages=AsyncMock(),
            transfer_message_to_web_target=fake_transfer,
            transfer_web_discussion_replies_to_target=fake_comments,
            skip_transfer_item_for_media_type=skip_topic,
        )

    def test_single_message_wrong_topic_skips_transfer_and_comments(self):
        task_id = self._single_task(include_comment=True)
        transferred, comments, skipped = [], [], []
        wrong = _forum_message(1, 1)
        host = self._single_host(wrong, transferred=transferred, comment_calls=comments, skipped=skipped)
        asyncio.run(WebTransferRunner(host).process_task(task_id))
        self.assertEqual([], transferred)
        self.assertEqual([], comments)
        self.assertEqual(1, len(skipped))
        items = self.store.list_items(task_id)
        self.assertEqual(TransferStatus.SKIPPED, items[0]["status"])

    def test_single_message_matching_topic_transfers_and_keeps_comments(self):
        task_id = self._single_task(include_comment=True)
        transferred, comments, skipped = [], [], []
        right = _forum_message(2, 42)
        host = self._single_host(right, transferred=transferred, comment_calls=comments, skipped=skipped)
        asyncio.run(WebTransferRunner(host).process_task(task_id))
        self.assertEqual([2], transferred)
        self.assertEqual(1, len(comments))
        self.assertEqual([], skipped)

    def test_direct_transfer_target_obeys_task_topic_ids(self):
        task_id = self._single_task(topic_ids=[42])
        task = self.store.get_task(task_id)
        skipped = []
        host = SimpleNamespace(
            transfer_store=self.store,
            skip_transfer_item_for_media_type=lambda **kw: skipped.append(kw) or self.store.add_item(
                task_id=kw["task"]["id"],
                source_chat_id=kw["origin_chat_id"],
                source_message_id=getattr(kw["message"], "id", None),
                range_message_id=kw.get("range_message_id"),
                source_link=kw["source_link"],
                target_link="https://t.me/pikpak_bot",
                media_type="filtered",
                phase="skipped",
                status=TransferStatus.SKIPPED,
                error_message=kw["reject_reason"],
            ),
        )
        runner = WebTransferRunner(host)
        result = asyncio.run(runner.transfer_message_to_web_target(
            task=task,
            message=_forum_message(5, 20),
            origin_chat_id=-100123,
            target_chat_id=-100456,
            source_link="https://t.me/forum",
            range_message_id=5,
        ))
        self.assertFalse(result)
        self.assertEqual(1, len(skipped))

    def test_discussion_reply_is_not_filtered_as_forum_topic(self):
        task_id = self.store.create_task(
            "https://t.me/forum", "https://t.me/pikpak_bot",
            include_comment=True, topic_ids=[42],
        )
        task = self.store.get_task(task_id)
        comment = SimpleNamespace(
            id=11, text="comment", link="https://t.me/discuss/11",
            chat=SimpleNamespace(id=-100999), media_group_id=None,
            video=None, photo=None, document=None, audio=None, voice=None,
            video_note=None, animation=None, caption=None, empty=False,
        )

        class FakeClient:
            async def get_discussion_message(self, chat_id, message_id):
                raise ValueError("use source thread")

            async def get_discussion_replies(self, chat_id, message_id):
                yield comment

            async def get_messages(self, chat_id, message_ids):
                return SimpleNamespace(id=message_ids, chat=SimpleNamespace(id=chat_id), link="https://t.me/forum/1")

        calls = []

        async def fake_transfer(**kwargs):
            calls.append(kwargs)
            return False

        host = SimpleNamespace(
            app=SimpleNamespace(client=FakeClient()),
            gc=SimpleNamespace(forward_type={"text": True}),
            transfer_store=self.store,
            check_type=lambda message, media_types_override=None: True,
            find_resumable_transfer_item=lambda *args, **kwargs: None,
            transfer_message_to_web_target=fake_transfer,
            wait_between_transfer_messages=AsyncMock(),
        )
        runner = WebTransferRunner(host)
        asyncio.run(runner.transfer_web_discussion_replies_to_target(
            task=task,
            source_chat_id=-100123,
            source_message_id=1,
            target_chat_id=-100456,
            expected_total=1,
        ))
        self.assertEqual(1, len(calls))
        self.assertIs(comment, calls[0]["message"])
        self.assertIs(False, calls[0].get("apply_topic_filter"))


if __name__ == "__main__":
    unittest.main()
