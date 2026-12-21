import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import update as u


class Deployment(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(tmp.name)
        u.STATE.mkdir(parents=True)
        u.DB.parent.mkdir()
        with sqlite3.connect(u.DB) as db:
            db.execute("CREATE TABLE links (enabled INTEGER)")
            db.execute("INSERT INTO links VALUES (1)")
        self.original = "services:\n  bot:\n    build: .\n    env_file: .env\n"
        u.COMPOSE.write_text(self.original)
        self.candidate = u.IMAGE + "@sha256:" + "a" * 64
        self.verified = self.mock("verify")
        self.started = self.mock("start")
        self.compose = self.mock("compose")
        self.mock("approved", return_value=self.candidate)
        self.mock("container", return_value="container")
        self.mock("inspect", return_value=("running", "0", "old"))
        self.mock("image_id", side_effect=lambda ref: "new" if ref == self.candidate else "old")
        self.mock("run", return_value="local:latest")
        self.mock("service", side_effect=lambda: {"image": self.candidate}
                  if self.candidate in u.COMPOSE.read_text() else {})

    def mock(self, name, **kwargs):
        p = patch.object(u, name, **kwargs)
        self.addCleanup(p.stop)
        return p.start()

    def test_update_backup_and_rollback(self):
        u.update("check")
        self.compose.assert_not_called()
        self.assertEqual(u.COMPOSE.read_text(), self.original)
        u.update("update")
        self.verified.assert_called_once_with("new")
        self.assertIn("image: " + self.candidate, u.COMPOSE.read_text())
        record = json.loads(u.LAST.read_text())
        with sqlite3.connect(u.DB) as db:
            db.execute("UPDATE links SET enabled=0")
        with sqlite3.connect(Path(record["directory"]) / "bot.sqlite") as db:
            self.assertEqual(db.execute("SELECT enabled FROM links").fetchone(), (1,))
        u.update("rollback")
        self.verified.assert_called_with("old")
        self.assertEqual(u.COMPOSE.read_text(), self.original)
        with sqlite3.connect(u.DB) as db:
            self.assertEqual(db.execute("SELECT enabled FROM links").fetchone(), (0,))
        u.update("update")
        self.assertEqual(self.started.call_count, 2)

    def test_failed_readiness_restores_and_blocks_until_retry(self):
        self.verified.side_effect = [RuntimeError("not ready"), None, None]
        with self.assertRaisesRegex(RuntimeError, "not ready"):
            u.update("update")
        self.assertEqual(u.COMPOSE.read_text(), self.original)
        self.assertFalse(u.PENDING.exists())
        u.update("update")
        self.assertEqual(self.started.call_count, 2)
        u.update("retry")
        self.assertEqual(self.started.call_count, 3)
        self.assertFalse(u.rejected(self.candidate).exists())

    def test_backup_failure_restores_without_applying(self):
        self.mock("backup", side_effect=RuntimeError("backup failed"))
        with self.assertRaisesRegex(RuntimeError, "backup failed"):
            u.update("update")
        self.verified.assert_called_once_with("old")
        self.assertEqual(u.COMPOSE.read_text(), self.original)

    def test_interrupted_update_recovers_before_accessing_registry(self):
        u.update("update")
        u.LAST.rename(u.PENDING)
        self.mock("approved", side_effect=AssertionError("unexpected registry call"))
        u.update("update")
        self.assertEqual(u.COMPOSE.read_text(), self.original)
        self.assertFalse(u.PENDING.exists())

    def test_same_image_skips_restart(self):
        u.COMPOSE.write_text(u.pinned(self.original, self.candidate))
        self.mock("inspect", return_value=("running", "0", "new"))
        u.update("update")
        self.started.assert_not_called()
        self.compose.assert_not_called()

    def test_health_requires_all_services(self):
        ready = [json.dumps({"msg": m, "level": 30}) for m in
                 ("Discord ready", "Resonite session extended", "SignalR connected")]
        self.assertTrue(u.messages_ready("\n".join(ready)))
        self.assertFalse(u.messages_ready("\n".join(ready[:2])))
        self.assertFalse(u.messages_ready("\n".join(ready + ['{"level":40,"msg":"SignalR disconnected"}'])))
