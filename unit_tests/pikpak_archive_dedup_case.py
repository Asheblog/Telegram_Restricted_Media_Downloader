# coding=UTF-8
"""PikPak archive target-name dedup: same post media must never overwrite.

Regression for the observed bug where several media files sharing one
``{message_id} - {shared_title}`` archive name were all rclone ``moveto``'d to the
same target path — the last move silently overwrote the earlier ones, leaving a
single file on PikPak while SQLite kept one item (with distinct size) per file.
"""
import json
import sys
import unittest

from unit_tests.pyrogram_stub import install_pyrogram_stub

install_pyrogram_stub()
sys.argv = [sys.argv[0]]

from module.adapters.pikpak.archive import RclonePikPakArchiveClient

NOW = 1786284000.0
TRANSFERRED_AT = NOW - 60


class _FakeCompleted:
    def __init__(self, returncode=0, stdout='', stderr=''):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


def _lsjson_items(names_sizes):
    return [
        {
            'Name': name,
            'Path': name,
            'Size': size,
            'IsDir': False,
            'ModTime': '2026-08-09T13:59:00Z',
        }
        for name, size in names_sizes
    ]


class _FakeArchiveRunner:
    """Stateful rclone runner: My Telegram ingest vs archive target dir listings."""

    def __init__(self, ingest_files, target_dir_remote, initial_target=()):
        self.ingest_files = list(ingest_files)  # (name, size)
        self.target_dir_remote = target_dir_remote
        self.target_names = set(initial_target or ())
        self.calls = []
        self.moveto_calls = []
        # parent -> leaf names; PikPak-style duplicates allowed (append on every mkdir).
        self.dirs_by_parent = {}

    def __call__(self, args, **kwargs):
        self.calls.append(args)
        command = list(args)
        if len(command) >= 2 and command[1] == 'lsjson':
            remote = command[2]
            if '--dirs-only' in command:
                path = remote.split(':', 1)[1] if ':' in remote else remote
                path = path.strip('/')
                leaves = self.dirs_by_parent.get(path, [])
                items = [{'Name': name, 'Path': name, 'IsDir': True} for name in leaves]
                return _FakeCompleted(stdout=json.dumps(items))
            if remote.startswith('pikpak:Telegram'):
                # Target-dir listings (dedup probe + recursive fallback).
                return _FakeCompleted(
                    stdout=json.dumps(_lsjson_items(
                        [(name, 1) for name in sorted(self.target_names)]
                    )),
                )
            # My Telegram ingest listing.
            return _FakeCompleted(
                stdout=json.dumps(_lsjson_items(self.ingest_files)),
            )
        if len(command) >= 2 and command[1] == 'mkdir':
            remote = command[2]
            path = remote.split(':', 1)[1] if ':' in remote else remote
            path = path.strip('/')
            parent, leaf = path.rsplit('/', 1) if '/' in path else ('', path)
            self.dirs_by_parent.setdefault(parent, []).append(leaf)
            return _FakeCompleted()
        if len(command) >= 2 and command[1] == 'moveto':
            source = command[2]
            target = command[3]
            self.moveto_calls.append((source, target))
            target_name = target.rsplit('/', 1)[-1]
            self.target_names.add(target_name)
            source_name = source.rsplit('/', 1)[-1]
            self.ingest_files = [
                (name, size) for (name, size) in self.ingest_files if name != source_name
            ]
            return _FakeCompleted()
        raise AssertionError(f'unexpected rclone command: {command}')


def _make_client(runner):
    client = RclonePikPakArchiveClient(
        {
            'enable': True,
            'remote': 'pikpak',
            'source_directory': 'My Telegram',
            'root_directory': 'Telegram',
            'poll_seconds': 0,
            'poll_cap_seconds': 0,
            'poll_interval_seconds': 0,
            # 0 keeps the poll deadline at now() (frozen clock must not spin forever);
            # transferred_at == ModTime - 60 still matches exactly at window 0.
            'match_window_seconds': 0,
        },
        runner=runner,
        now=lambda: NOW,
    )
    return client


class UniqueArchiveTargetNameCase(unittest.TestCase):
    def test_free_name_returns_unchanged(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        self.assertEqual(
            '2509 - title.mp4',
            unique_archive_target_name([], '2509 - title.mp4'),
        )

    def test_occupied_name_gets_parenthesized_suffix(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = ['2509 - title.mp4', '2509 - title (1).mp4', '2509 - title (3).mp4']
        self.assertEqual(
            '2509 - title (2).mp4',
            unique_archive_target_name(existing, '2509 - title.mp4'),
        )

    def test_sequential_same_post_media_get_increasing_suffixes(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = []
        names = []
        for _ in range(5):
            name = unique_archive_target_name(existing, '2509 - title.mp4')
            names.append(name)
            existing.append(name)
        self.assertEqual(5, len(set(names)))
        self.assertEqual(
            [
                '2509 - title.mp4',
                '2509 - title (1).mp4',
                '2509 - title (2).mp4',
                '2509 - title (3).mp4',
                '2509 - title (4).mp4',
            ],
            names,
        )

    def test_explicit_parenthesized_name_kept_when_free(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        self.assertEqual(
            'clip (1).mp4',
            unique_archive_target_name(['clip.mp4'], 'clip (1).mp4'),
        )

    def test_explicit_parenthesized_name_rebased_when_occupied(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = ['clip.mp4', 'clip (1).mp4', 'clip (2).mp4']
        self.assertEqual(
            'clip (3).mp4',
            unique_archive_target_name(existing, 'clip (1).mp4'),
        )

    def test_comparison_is_case_insensitive(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = ['2509 - TITLE.MP4', '2509 - title (1).mp4']
        self.assertEqual(
            '2509 - title (2).mp4',
            unique_archive_target_name(existing, '2509 - title.mp4'),
        )

    def test_different_extension_does_not_collide(self):
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = ['2509 - title.mp4']
        self.assertEqual(
            '2509 - title.jpg',
            unique_archive_target_name(existing, '2509 - title.jpg'),
        )

    def test_ingest_suffix_matches_archived_bare_name(self):
        """PikPak's own ``name (1).ext`` ingest must be deduped against archives."""
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = ['clip.mp4', 'clip (1).mp4']
        self.assertEqual(
            'clip (2).mp4',
            unique_archive_target_name(existing, 'clip (1).mp4'),
        )

    def test_exhaustion_returns_none_instead_of_occupied_name(self):
        """Never return the occupied bare name (that would overwrite on moveto)."""
        from module.adapters.pikpak.archive import unique_archive_target_name

        existing = ['clip.mp4'] + [f'clip ({i}).mp4' for i in range(1, 1000)]
        self.assertIsNone(unique_archive_target_name(existing, 'clip.mp4'))


class ArchiveFileDedupCase(unittest.TestCase):
    def test_two_same_target_files_get_distinct_moveto_paths(self):
        """Red on the bug: both files used to moveto the exact same target path."""
        runner = _FakeArchiveRunner(
            ingest_files=[('bot_media_0.mp4', 100), ('bot_media_1.mp4', 200)],
            target_dir_remote='pikpak:Telegram/chan/2509 - title',
        )
        client = _make_client(runner)
        shared_name = '2509 - title.mp4'

        first = client.archive_file(
            source_folder='chan/2509 - title',
            file_name=shared_name,
            file_size=100,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )
        second = client.archive_file(
            source_folder='chan/2509 - title',
            file_name=shared_name,
            file_size=200,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )

        self.assertTrue(first.ok)
        self.assertTrue(second.ok)
        self.assertEqual(2, len(runner.moveto_calls))
        targets = [target for _, target in runner.moveto_calls]
        self.assertEqual(2, len(set(targets)), targets)
        self.assertIn(
            'pikpak:Telegram/chan/2509 - title/2509 - title.mp4',
            targets,
        )
        self.assertIn(
            'pikpak:Telegram/chan/2509 - title/2509 - title (1).mp4',
            targets,
        )

    def test_bare_name_retry_matches_suffixed_archived_file(self):
        """Red on the bug: retry of a bare deterministic name must match the
        deduped ``(N)`` file already in the target dir, not report not_found."""
        runner = _FakeArchiveRunner(
            ingest_files=[],
            target_dir_remote='pikpak:Telegram/chan/2509 - title',
            initial_target=('2509 - title (1).mp4',),
        )
        client = _make_client(runner)

        result = client.archive_file(
            source_folder='chan/2509 - title',
            file_name='2509 - title.mp4',
            file_size=200,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )

        self.assertTrue(result.ok, result.message)
        self.assertEqual('already_archived', result.status)
        self.assertEqual(
            'Telegram/chan/2509 - title/2509 - title (1).mp4',
            result.archive_path,
        )
        self.assertEqual([], runner.moveto_calls)

    def test_concurrent_same_target_archives_do_not_overwrite(self):
        """Both runs see the other's landed file via the target-dir listing."""
        runner = _FakeArchiveRunner(
            ingest_files=[('bot_media_0.mp4', 100), ('bot_media_1.mp4', 200)],
            target_dir_remote='pikpak:Telegram/chan/2509 - title',
        )
        client = _make_client(runner)
        shared_name = '2509 - title.mp4'

        first = client.archive_file(
            source_folder='chan/2509 - title',
            file_name=shared_name,
            file_size=100,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )
        second = client.archive_file(
            source_folder='chan/2509 - title',
            file_name=shared_name,
            file_size=200,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )

        self.assertTrue(first.ok)
        self.assertTrue(second.ok)
        self.assertEqual(
            'pikpak:Telegram/chan/2509 - title/2509 - title.mp4',
            runner.moveto_calls[0][1],
        )
        self.assertEqual(
            'pikpak:Telegram/chan/2509 - title/2509 - title (1).mp4',
            runner.moveto_calls[1][1],
        )

    def test_target_listing_and_moveto_hold_dedup_lock(self):
        """The dedup list→moveto decision must be atomic against concurrent archives."""
        runner = _FakeArchiveRunner(
            ingest_files=[('bot_media_0.mp4', 100)],
            target_dir_remote='pikpak:Telegram/chan/2509 - title',
        )
        client = _make_client(runner)
        lock_checks = []

        original_list = client._list_dir_file_names
        original_moveto = client.moveto

        def checked_list(remote_dir):
            lock_checks.append(('list', client._dedup_lock.locked()))
            return original_list(remote_dir)

        def checked_moveto(source_path, target_path):
            lock_checks.append(('moveto', client._dedup_lock.locked()))
            return original_moveto(source_path, target_path)

        client._list_dir_file_names = checked_list
        client.moveto = checked_moveto

        result = client.archive_file(
            source_folder='chan/2509 - title',
            file_name='2509 - title.mp4',
            file_size=100,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )

        self.assertTrue(result.ok)
        self.assertTrue(lock_checks)
        for stage, held in lock_checks:
            self.assertTrue(held, f'{stage} ran outside the dedup lock')
        self.assertFalse(client._dedup_lock.locked())

    def test_bare_name_ignores_unrelated_existing_files(self):
        runner = _FakeArchiveRunner(
            ingest_files=[('bot_media_0.mp4', 100)],
            target_dir_remote='pikpak:Telegram/chan/2509 - title',
            initial_target=('other.mp4',),
        )
        client = _make_client(runner)
        result = client.archive_file(
            source_folder='chan/2509 - title',
            file_name='2509 - title.mp4',
            file_size=100,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )

        self.assertTrue(result.ok)
        self.assertEqual(1, len(runner.moveto_calls))
        self.assertEqual(
            'pikpak:Telegram/chan/2509 - title/2509 - title.mp4',
            runner.moveto_calls[0][1],
        )


class _PikPakDuplicateDirRunner:
    """Simulates PikPak: each mkdir of an existing leaf name creates another folder.

    Real PikPak allows multiple directories with the identical display name under the
    same parent; rclone ``mkdir`` is therefore not idempotent. This runner counts
    every mkdir and surfaces duplicates via dirs-only lsjson so ``directory_exists``
    can observe them.
    """

    def __init__(self):
        # parent_path -> list of leaf names (duplicates allowed)
        self.dirs_by_parent = {}
        self.mkdir_paths = []
        self.calls = []

    def __call__(self, args, **kwargs):
        self.calls.append(list(args))
        command = list(args)
        if len(command) >= 2 and command[1] == 'mkdir':
            remote = command[2]
            path = remote.split(':', 1)[1] if ':' in remote else remote
            path = path.strip('/')
            parent, leaf = path.rsplit('/', 1) if '/' in path else ('', path)
            self.dirs_by_parent.setdefault(parent, []).append(leaf)
            self.mkdir_paths.append(path)
            return _FakeCompleted()
        if len(command) >= 2 and command[1] == 'lsjson' and '--dirs-only' in command:
            remote = command[2]
            path = remote.split(':', 1)[1] if ':' in remote else remote
            path = path.strip('/')
            leaves = self.dirs_by_parent.get(path, [])
            items = [{'Name': name, 'Path': name, 'IsDir': True} for name in leaves]
            return _FakeCompleted(stdout=json.dumps(items))
        if len(command) >= 2 and command[1] == 'lsjson':
            return _FakeCompleted(stdout='[]')
        raise AssertionError(f'unexpected rclone command: {command}')


class EnsureDirectoryIdempotentCase(unittest.TestCase):
    """Regression: concurrent same-post archives must not create duplicate folders.

    Symptom (user screenshot): under the Source Channel Folder, several folders with the
    exact same ``{postId} - {title}`` name appear with the same mtime — one per
    concurrent ``rclone mkdir`` of the shared Source Post Archive Path.
    """

    def test_ensure_directory_skips_mkdir_when_leaf_already_exists(self):
        runner = _PikPakDuplicateDirRunner()
        client = _make_client(runner)
        target = 'Telegram/jibahenyanga/5962 - shared title'

        client.ensure_directory(target)
        client.ensure_directory(target)

        self.assertEqual([target], runner.mkdir_paths)
        self.assertEqual(
            1,
            runner.dirs_by_parent.get('Telegram/jibahenyanga', []).count('5962 - shared title'),
        )

    def test_concurrent_ensure_directory_creates_leaf_once(self):
        import threading

        runner = _PikPakDuplicateDirRunner()
        client = _make_client(runner)
        target = 'Telegram/jibahenyanga/5955 - shared title'
        barrier = threading.Barrier(4)
        errors = []

        def worker():
            try:
                barrier.wait(timeout=5)
                client.ensure_directory(target)
            except Exception as exc:  # pragma: no cover - surfaced below
                errors.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)

        self.assertEqual([], errors)
        self.assertEqual([target], runner.mkdir_paths)
        self.assertEqual(
            1,
            runner.dirs_by_parent.get('Telegram/jibahenyanga', []).count('5955 - shared title'),
        )

    def test_archive_file_reuses_existing_post_folder_without_second_mkdir(self):
        """Same album path archived twice must not mkdir the leaf a second time."""
        runner = _FakeArchiveRunner(
            ingest_files=[('bot_media_0.mp4', 100), ('bot_media_1.mp4', 200)],
            target_dir_remote='pikpak:Telegram/jibahenyanga/5962 - title',
        )
        client = _make_client(runner)
        shared_folder = 'jibahenyanga/5962 - title'
        shared_name = '5962 - title.mp4'

        first = client.archive_file(
            source_folder=shared_folder,
            file_name=shared_name,
            file_size=100,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )
        second = client.archive_file(
            source_folder=shared_folder,
            file_name=shared_name,
            file_size=200,
            transferred_at=TRANSFERRED_AT,
            match_original_name=False,
        )

        self.assertTrue(first.ok)
        self.assertTrue(second.ok)
        leaves = runner.dirs_by_parent.get('Telegram/jibahenyanga', [])
        self.assertEqual(1, leaves.count('5962 - title'), leaves)

if __name__ == '__main__':
    unittest.main()
