# coding=UTF-8
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from module.persistence.transfer_store import TransferStore


class StoreBackgroundMaintenanceCase(unittest.TestCase):
    def test_background_worker_logs_maintenance_error_and_stays_alive(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            try:
                with patch.object(
                    store, 'maintain', side_effect=RuntimeError('maintenance boom')
                ), patch('module.persistence.transfer_store.log.exception') as m_log:
                    store.start_background_maintenance(interval_seconds=0.05)
                    try:
                        deadline = time.monotonic() + 1.5
                        while not m_log.called and time.monotonic() < deadline:
                            time.sleep(0.02)
                        self.assertTrue(m_log.called, 'maintenance exception must be logged')
                        self.assertTrue(
                            store._bg_maintenance_thread
                            and store._bg_maintenance_thread.is_alive()
                        )
                    finally:
                        store.stop_background_maintenance()
            finally:
                store.close()

    def test_maintain_does_not_overlap_across_threads(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            entered = threading.Event()
            release = threading.Event()
            calls = []

            def blocking_purge(force=False):
                calls.append(force)
                entered.set()
                release.wait(timeout=2.0)
                return {}

            try:
                with patch.object(store, 'purge_old_event_records', side_effect=blocking_purge):
                    worker = threading.Thread(target=lambda: store.maintain(force=True))
                    worker.start()
                    self.assertTrue(entered.wait(1.0), 'first maintain did not enter')
                    second = store.maintain(force=True)
                    release.set()
                    worker.join(timeout=2.0)
                    self.assertFalse(worker.is_alive())
                    self.assertFalse(second)
                    self.assertEqual([True], calls)
            finally:
                release.set()
                store.close()

    def test_reconcile_does_not_overlap_across_threads(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            store = TransferStore(directory=tmp)
            entered = threading.Event()
            release = threading.Event()
            calls = []

            def blocking_fail_stale(timeout_seconds):
                calls.append(timeout_seconds)
                entered.set()
                release.wait(timeout=2.0)
                return 0

            try:
                with patch.object(
                    store, '_fail_stale_active_items', side_effect=blocking_fail_stale
                ):
                    worker = threading.Thread(
                        target=lambda: store.reconcile_active_tasks(force=True)
                    )
                    worker.start()
                    self.assertTrue(entered.wait(1.0), 'first reconcile did not enter')
                    second = store.reconcile_active_tasks(force=True)
                    release.set()
                    worker.join(timeout=2.0)
                    self.assertFalse(worker.is_alive())
                    self.assertEqual(0, second)
                    self.assertEqual(1, len(calls))
            finally:
                release.set()
                store.close()

    def test_background_worker_runs_and_skips_sync_reconcile_while_active(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TransferStore(directory=tmp)
            try:
                store.start_background_maintenance(interval_seconds=0.05)
                try:
                    self.assertTrue(store._bg_maintenance_active)
                    with patch.object(store, 'reconcile_active_tasks') as m_reconcile, \
                         patch.object(store, 'maintain') as m_maintain:
                        store.connect(run_maintenance=True)
                        m_reconcile.assert_not_called()
                        m_maintain.assert_not_called()
                    time.sleep(0.12)
                    self.assertTrue(store._bg_maintenance_thread and store._bg_maintenance_thread.is_alive())
                finally:
                    store.stop_background_maintenance()
                self.assertFalse(store._bg_maintenance_active)
            finally:
                store.close()

    def test_connect_runs_sync_maintenance_when_worker_inactive(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TransferStore(directory=tmp)
            try:
                with patch.object(store, 'reconcile_active_tasks') as m_reconcile, \
                     patch.object(store, 'maintain') as m_maintain:
                    store.connect(run_maintenance=True)
                    m_maintain.assert_called_once()
                    m_reconcile.assert_called_once()
            finally:
                store.close()


if __name__ == '__main__':
    unittest.main()
