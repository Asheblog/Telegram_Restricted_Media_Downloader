# coding=UTF-8
"""Watch Inline Transfer Task 的 watch_id 归属与 WebUI 下载记录列表。"""

import sys
import tempfile
import unittest

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
sys.argv = [sys.argv[0]]


class WatchInlineDownloadRecordsCase(unittest.TestCase):
    def test_create_task_persists_watch_id(self):
        from module.persistence.transfer_store import ExecutionMode, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            task_id = store.create_task(
                "https://t.me/c/4209310295/5433",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:https://t.me/c/4209310295->https://t.me/pikpak_bot",
            )
            task = store.get_task(task_id)
            self.assertEqual(
                "forward:https://t.me/c/4209310295->https://t.me/pikpak_bot",
                task["watch_id"],
            )

    def test_ensure_download_fallback_persists_watch_id(self):
        from module.transfer.watch_inline import ensure_download_fallback_transfer_task
        from module.persistence.transfer_store import ExecutionMode, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            watch_id = "forward:https://t.me/ctuxas->https://t.me/pikpak_bot"
            task_id = ensure_download_fallback_transfer_task(
                store=store,
                source_link="https://t.me/ctuxas/99",
                target_link="https://t.me/pikpak_bot",
                target_profile="pikpak",
                watch_id=watch_id,
            )
            task = store.get_task(task_id)
            self.assertEqual(ExecutionMode.WATCH_INLINE, task["execution_mode"])
            self.assertEqual(watch_id, task["watch_id"])

    def test_task_list_excludes_watch_inline_tasks(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            store.create_task(
                "https://t.me/web/1",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WEB_QUEUE,
            )
            store.create_task(
                "https://t.me/watch/2",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            payload = WebUiViewModel(store).task_list()
            ids_links = [t["source_link"] for t in payload["tasks"]]
            self.assertEqual(["https://t.me/web/1"], ids_links)

    def test_watch_download_tasks_matches_watch_id_and_legacy_heuristic(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            watch_id = "forward:https://t.me/ctuxas->https://t.me/pikpak_bot"
            store.upsert_live_transfer_watch(
                watch_id=watch_id,
                watch_type="forward",
                source_link="https://t.me/ctuxas",
                target_link="https://t.me/pikpak_bot",
                status="running",
            )
            linked = store.create_task(
                "https://t.me/ctuxas/10",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id=watch_id,
            )
            legacy = store.create_task(
                "https://t.me/ctuxas/11",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
            )
            other = store.create_task(
                "https://t.me/other/12",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:other->pikpak",
            )
            store.update_task(linked, status=TransferStatus.RUNNING, started=True)
            store.update_task(legacy, status=TransferStatus.SUCCESS, finished=True)
            store.update_task(other, status=TransferStatus.FAILURE, finished=True)

            payload = WebUiViewModel(store).watch_download_tasks(watch_id)
            ids = sorted(t["id"] for t in payload["tasks"])
            self.assertEqual(sorted([linked, legacy]), ids)
            self.assertEqual(1, payload["counts"]["active"])
            self.assertEqual(1, payload["counts"]["completed"])
            self.assertEqual(0, payload["counts"]["failed"])

    def test_attach_download_counts_to_watches(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.transfer.live_watch import LiveWatchManager
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore
        from module.utils.util import make_forward_watch_rule

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            rule = make_forward_watch_rule(
                "https://t.me/ctuxas", "https://t.me/pikpak_bot"
            )
            watch_id = LiveWatchManager.forward_watch_id(rule)
            store.upsert_live_transfer_watch(
                watch_id=watch_id,
                watch_type="forward",
                source_link="https://t.me/ctuxas",
                target_link="https://t.me/pikpak_bot",
                status="running",
            )
            active_id = store.create_task(
                "https://t.me/ctuxas/10",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id=watch_id,
            )
            completed_id = store.create_task(
                "https://t.me/ctuxas/11",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id=watch_id,
            )
            legacy_completed_id = store.create_task(
                "https://t.me/ctuxas/12",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
            )
            failed_id = store.create_task(
                "https://t.me/ctuxas/13",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id=watch_id,
            )
            legacy_failed_id = store.create_task(
                "https://t.me/ctuxas/14",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
            )
            store.update_task(active_id, status=TransferStatus.RUNNING, started=True)
            store.update_task(
                completed_id, status=TransferStatus.SUCCESS, finished=True
            )
            store.update_task(
                legacy_completed_id, status=TransferStatus.SUCCESS, finished=True
            )
            store.update_task(failed_id, status=TransferStatus.FAILURE, finished=True)
            store.update_task(
                legacy_failed_id, status=TransferStatus.FAILURE, finished=True
            )

            manager = LiveWatchManager(
                transfer_store_getter=lambda: store,
                listen_forward_chat={rule: object()},
            )
            watches = manager.list_watches()
            WebUiViewModel(store).attach_download_counts_to_watches(watches)
            self.assertEqual(1, len(watches))
            watch = watches[0]
            self.assertEqual(1, watch["download_queue_count"])
            self.assertEqual(2, watch["download_completed_count"])
            self.assertEqual(2, watch["download_failed_count"])

    def test_watch_download_tasks_expose_display_file_name_and_active_progress(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            watch_id = "forward:https://t.me/c/4209310295->https://t.me/pikpak_bot"
            store.upsert_live_transfer_watch(
                watch_id=watch_id,
                watch_type="forward",
                source_link="https://t.me/c/4209310295",
                target_link="https://t.me/pikpak_bot",
                status="running",
            )
            active_id = store.create_task(
                "https://t.me/c/4209310295/5638",
                "https://t.me/pikpak_bot",
                target_profile="pikpak",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id=watch_id,
            )
            done_id = store.create_task(
                "https://t.me/c/4209310295/5637",
                "https://t.me/pikpak_bot",
                target_profile="pikpak",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id=watch_id,
            )
            store.update_task(
                active_id, status=TransferStatus.RUNNING, total_items=1, started=True
            )
            store.update_task(
                done_id, status=TransferStatus.SUCCESS, total_items=1, finished=True
            )
            store.add_item(
                task_id=active_id,
                source_chat_id="4209310295",
                source_message_id=5638,
                source_link="https://t.me/c/4209310295/5638",
                target_link="https://t.me/pikpak_bot",
                media_type="video",
                file_name="clip.mp4",
                file_size=1000,
                phase="downloading",
                status=TransferStatus.RUNNING,
            )
            active_item_id = store.list_items(active_id)[0]["id"]
            store.update_item_progress(
                item_id=active_item_id,
                phase="downloading",
                download_current=420,
                download_total=1000,
                download_speed_bps=2048,
                upload_current=0,
                upload_total=1000,
                upload_speed_bps=0,
            )
            store.add_item(
                task_id=done_id,
                source_chat_id="4209310295",
                source_message_id=5637,
                source_link="https://t.me/c/4209310295/5637",
                target_link="https://t.me/pikpak_bot",
                media_type="video",
                file_name="done.mp4",
                file_size=500,
                phase="uploaded",
                status=TransferStatus.SUCCESS,
            )

            payload = WebUiViewModel(store).watch_download_tasks(watch_id)
            by_id = {task["id"]: task for task in payload["tasks"]}

            self.assertEqual("clip.mp4", by_id[active_id]["display_file_name"])
            self.assertEqual("clip.mp4", by_id[active_id]["active_file_name"])
            self.assertEqual(42, by_id[active_id]["active_progress_percent"])
            self.assertEqual(2048, by_id[active_id]["active_speed_bps"])
            self.assertEqual("done.mp4", by_id[done_id]["display_file_name"])

    def test_task_list_surfaces_active_watch_inline_progress_and_stats(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            web_id = store.create_task(
                "https://t.me/web/1",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WEB_QUEUE,
            )
            active_id = store.create_task(
                "https://t.me/watch/2",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            done_id = store.create_task(
                "https://t.me/watch/3",
                "https://t.me/pikpak_bot",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            store.update_task(web_id, status=TransferStatus.RUNNING, total_items=1, started=True)
            store.update_task(active_id, status=TransferStatus.RUNNING, total_items=1, started=True)
            store.update_task(done_id, status=TransferStatus.SUCCESS, total_items=1, finished=True)
            store.add_item(
                task_id=active_id,
                source_chat_id="123",
                source_message_id=2,
                source_link="https://t.me/watch/2",
                target_link="https://t.me/pikpak_bot",
                media_type="video",
                file_name="fallback.mp4",
                file_size=2000,
                phase="uploading",
                status=TransferStatus.RUNNING,
            )
            item_id = store.list_items(active_id)[0]["id"]
            store.update_item_progress(
                item_id=item_id,
                phase="uploading",
                download_current=2000,
                download_total=2000,
                download_speed_bps=0,
                upload_current=500,
                upload_total=2000,
                upload_speed_bps=4096,
            )

            payload = WebUiViewModel(store).task_list()
            self.assertEqual([web_id], [t["id"] for t in payload["tasks"]])
            self.assertEqual([active_id], [t["id"] for t in payload["watch_inline_active_tasks"]])
            active_task = payload["watch_inline_active_tasks"][0]
            self.assertEqual("uploading", active_task["active_phase"])
            self.assertEqual(25, active_task["active_progress_percent"])
            self.assertEqual(500, active_task["active_progress_current"])
            self.assertEqual(2000, active_task["active_progress_total"])
            self.assertEqual(4096, active_task["active_speed_bps"])
            self.assertEqual("fallback.mp4", active_task["display_file_name"])
            self.assertEqual(2, payload["watch_inline_stats"]["total"])
            self.assertEqual(1, payload["watch_inline_stats"]["active"])
            self.assertEqual(1, payload["watch_inline_stats"]["running"])
            self.assertEqual(1, payload["watch_inline_stats"]["completed"])

    def test_watch_inline_tasks_list_and_active_only_filter(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            running_id = store.create_task(
                "https://t.me/watch/1",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            failed_id = store.create_task(
                "https://t.me/watch/2",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            store.update_task(running_id, status=TransferStatus.RUNNING, started=True)
            store.update_task(failed_id, status=TransferStatus.FAILURE, finished=True)
            vm = WebUiViewModel(store)

            all_payload = vm.watch_inline_tasks(limit=50, active_only=False)
            self.assertEqual({running_id, failed_id}, {t["id"] for t in all_payload["tasks"]})
            self.assertEqual(1, all_payload["counts"]["active"])
            self.assertEqual(1, all_payload["counts"]["failed"])

            active_payload = vm.watch_inline_tasks(limit=50, active_only=True)
            self.assertEqual([running_id], [t["id"] for t in active_payload["tasks"]])
            self.assertEqual(2, active_payload["counts"]["total"])

    def test_watch_inline_default_prioritizes_active_and_filters_before_limit(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            running_id = store.create_task(
                "https://t.me/watch/running",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            pending_id = store.create_task(
                "https://t.me/watch/pending",
                execution_mode=ExecutionMode.WATCH_INLINE,
                watch_id="forward:a->b",
            )
            store.update_task(running_id, status=TransferStatus.RUNNING, started=True)
            # 120 条更新的终态记录不应挤出旧的在运行/排队记录。
            for index in range(120):
                old_id = store.create_task(
                    f"https://t.me/watch/old/{index}",
                    execution_mode=ExecutionMode.WATCH_INLINE,
                    watch_id="forward:a->b",
                )
                store.update_task(old_id, status=TransferStatus.SUCCESS, finished=True)

            vm = WebUiViewModel(store)
            default_payload = vm.watch_inline_tasks(limit=100)
            self.assertEqual([pending_id, running_id], [t["id"] for t in default_payload["tasks"][:2]])
            self.assertEqual(100, len(default_payload["tasks"]))
            self.assertEqual(122, default_payload["counts"]["total"])

            running_payload = vm.watch_inline_tasks(limit=100, status="running")
            self.assertEqual([pending_id, running_id], [t["id"] for t in running_payload["tasks"]])

    def test_watch_inline_status_filters_group_all_raw_statuses(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            ids = {}
            for status in (
                TransferStatus.RUNNING,
                TransferStatus.PENDING,
                TransferStatus.PAUSING,
                TransferStatus.PAUSED,
                TransferStatus.SUCCESS,
                TransferStatus.SKIPPED,
                TransferStatus.FAILURE,
            ):
                ids[status] = store.create_task(
                    f"https://t.me/watch/{status}",
                    execution_mode=ExecutionMode.WATCH_INLINE,
                    watch_id="forward:a->b",
                )
                store.update_task(ids[status], status=status)
            vm = WebUiViewModel(store)

            self.assertEqual(
                [ids[TransferStatus.PENDING], ids[TransferStatus.RUNNING]],
                [t["id"] for t in vm.watch_inline_tasks(status="running")["tasks"]],
            )
            self.assertEqual(
                [ids[TransferStatus.PAUSED], ids[TransferStatus.PAUSING]],
                [t["id"] for t in vm.watch_inline_tasks(status="paused")["tasks"]],
            )
            self.assertEqual(
                [ids[TransferStatus.SKIPPED], ids[TransferStatus.SUCCESS]],
                [t["id"] for t in vm.watch_inline_tasks(status="completed")["tasks"]],
            )
            self.assertEqual(
                [ids[TransferStatus.FAILURE]],
                [t["id"] for t in vm.watch_inline_tasks(status="failed")["tasks"]],
            )
            with self.assertRaises(ValueError):
                vm.watch_inline_tasks(status="unknown")

    def test_overview_active_ignores_paused_and_keeps_running_over_20(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            paused_ids = []
            for index in range(25):
                paused_id = store.create_task(
                    f"https://t.me/watch/paused/{index}",
                    execution_mode=ExecutionMode.WATCH_INLINE,
                    watch_id="forward:a->b",
                )
                store.update_task(paused_id, status=TransferStatus.PAUSED)
                paused_ids.append(paused_id)
            running_ids = []
            for index in range(3):
                running_id = store.create_task(
                    f"https://t.me/watch/running/{index}",
                    execution_mode=ExecutionMode.WATCH_INLINE,
                    watch_id="forward:a->b",
                )
                store.update_task(running_id, status=TransferStatus.RUNNING, started=True)
                running_ids.append(running_id)

            payload = WebUiViewModel(store).task_list()
            self.assertEqual(list(reversed(running_ids)), [t["id"] for t in payload["watch_inline_active_tasks"]])
            self.assertEqual(28, payload["watch_inline_stats"]["active"])

    def test_watch_inline_model_disables_unsupported_pause_resume(self):
        from module.adapters.webui.view_model import WebUiViewModel
        from module.persistence.transfer_store import ExecutionMode, TransferStatus, TransferStore

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            store = TransferStore(directory=directory)
            vm = WebUiViewModel(store)
            for status in (
                TransferStatus.RUNNING,
                TransferStatus.PAUSING,
                TransferStatus.PAUSED,
            ):
                task_id = store.create_task(
                    f"https://t.me/watch/{status}",
                    execution_mode=ExecutionMode.WATCH_INLINE,
                    watch_id="forward:a->b",
                )
                store.update_task(task_id, status=status)
                task = vm.task_detail(task_id)["task"]
                self.assertFalse(task["can_pause"])
                self.assertFalse(task["can_resume"])

    def test_tasks_handler_supports_execution_mode_watch_inline_query(self):
        from types import SimpleNamespace
        from module.adapters.webui.handlers.tasks import handle_get

        calls = []

        class FakeHandler:
            def _query_int(self, query, key, default):
                raw = (query.get(key) or [str(default)])[0]
                return int(raw)

            def _send_json(self, payload):
                calls.append(payload)

            def _send_error(self, error_code, fallback, status):
                calls.append({"error_code": error_code, "status": status})

        class FakeVM:
            def watch_inline_tasks(self, limit=100, active_only=False, status=None):
                return {"tasks": [], "counts": {"total": 0, "active": 0}, "limit": limit, "active_only": active_only, "status": status}

        server = SimpleNamespace(
            view_model=FakeVM(),
            get_settings=lambda: {"user": {}},
        )
        parsed = SimpleNamespace(path="/api/tasks", query="execution_mode=watch_inline&limit=25&active_only=1")
        self.assertTrue(handle_get(FakeHandler(), server, parsed))
        self.assertEqual(1, len(calls))
        self.assertEqual(25, calls[0]["limit"])
        self.assertTrue(calls[0]["active_only"])

        parsed_default = SimpleNamespace(path="/api/tasks", query="execution_mode=watch_inline")
        self.assertTrue(handle_get(FakeHandler(), server, parsed_default))
        self.assertEqual(100, calls[1]["limit"])
        self.assertFalse(calls[1]["active_only"])

        calls.clear()
        parsed_status = SimpleNamespace(path="/api/tasks", query="execution_mode=watch_inline&limit=100&status=running")
        self.assertTrue(handle_get(FakeHandler(), server, parsed_status))
        self.assertEqual("running", calls[0]["status"])
        self.assertEqual(100, calls[0]["limit"])

        for query in (
            "execution_mode=watch_inline&limit=0",
            "execution_mode=watch_inline&limit=201",
            "execution_mode=watch_inline&limit=abc",
            "execution_mode=watch_inline&status=unknown",
        ):
            calls.clear()
            self.assertTrue(handle_get(FakeHandler(), server, SimpleNamespace(path="/api/tasks", query=query)))
            self.assertEqual(400, int(calls[0]["status"]))
            self.assertIn("error_code", calls[0])

        calls.clear()
        parsed_both = SimpleNamespace(path="/api/tasks", query="execution_mode=watch_inline&active_only=1&status=failed")
        self.assertTrue(handle_get(FakeHandler(), server, parsed_both))
        self.assertIn("error_code", calls[0])
        self.assertEqual(400, int(calls[0]["status"]))

    def test_source_link_belongs_to_watch(self):
        from module.transfer.watch_inline import source_link_belongs_to_watch

        self.assertTrue(
            source_link_belongs_to_watch(
                "https://t.me/ctuxas/99", "https://t.me/ctuxas"
            )
        )
        self.assertTrue(
            source_link_belongs_to_watch(
                "https://t.me/c/4209310295/5433", "https://t.me/c/4209310295"
            )
        )
        self.assertFalse(
            source_link_belongs_to_watch(
                "https://t.me/ctuxas2/1", "https://t.me/ctuxas"
            )
        )


if __name__ == "__main__":
    unittest.main()
