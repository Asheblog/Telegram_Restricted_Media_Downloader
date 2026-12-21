# coding=UTF-8
import tempfile
import time
import unittest
from unittest.mock import patch

from module.persistence.transfer_store import TransferStore


class StoreBackgroundMaintenanceCase(unittest.TestCase):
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
