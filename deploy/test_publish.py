import io
import subprocess
import unittest
from unittest.mock import call, patch

import publish


TAG = "sha-" + "1" * 40
IMAGE = "ghcr.io/example/bot:" + TAG
DIGEST = "sha256:" + "a" * 64
PUSH = ["docker", "push", IMAGE]
INSPECT = ["docker", "buildx", "imagetools", "inspect", IMAGE]


def result(output, code=0):
    return subprocess.CompletedProcess([], code, stdout=output)


PUSHED = result(f"abcd: Pushed\n{TAG}: digest: {DIGEST} size: 2407\n")
VERIFIED = result(f"Name:      {IMAGE}\nDigest:    {DIGEST}\n")


class Publishing(unittest.TestCase):
    def setUp(self):
        def mock(name, **kwargs):
            p = patch(name, **kwargs)
            self.addCleanup(p.stop)
            return p.start()

        self.docker = mock("subprocess.run")
        self.sleep = mock("time.sleep")
        self.stderr = mock("sys.stderr", new_callable=io.StringIO)

    def commands(self):
        return [c.args[0] for c in self.docker.call_args_list]

    def test_unknown_blob_retries_the_same_push(self):
        self.docker.side_effect = [result("abcd: Pushed\nunknown blob\n", 1), PUSHED, VERIFIED]
        self.assertEqual(publish.publish(IMAGE), DIGEST)
        self.assertEqual(self.commands(), [PUSH, PUSH, INSPECT])
        self.sleep.assert_called_once_with(10)
        self.assertIn("unknown blob", self.stderr.getvalue())

    def test_retries_are_bounded(self):
        self.docker.side_effect = [result("BLOB_UNKNOWN", 1), result("unexpected status: 503", 1),
                                   subprocess.TimeoutExpired(PUSH, 120), result("connection reset by peer", 1)]
        with self.assertRaisesRegex(RuntimeError, "4 attempts"):
            publish.publish(IMAGE)
        self.assertEqual(self.commands(), [PUSH] * 4)
        self.assertEqual(self.sleep.call_args_list, [call(10), call(30), call(60)])

    def test_permanent_errors_stop_immediately(self):
        for error in ("denied: unknown blob", "401 Unauthorized", "invalid reference format"):
            with self.subTest(error=error):
                self.docker.reset_mock()
                self.docker.return_value = result(error, 1)
                with self.assertRaisesRegex(RuntimeError, "push failed"):
                    publish.publish(IMAGE)
                self.assertEqual(self.commands(), [PUSH])
                self.sleep.assert_not_called()

    def test_manifest_delay_only_retries_inspect(self):
        self.docker.side_effect = [PUSHED, result("manifest unknown", 1),
                                   result("TLS handshake timeout", 1), VERIFIED]
        self.assertEqual(publish.publish(IMAGE), DIGEST)
        self.assertEqual(self.commands(), [PUSH, INSPECT, INSPECT, INSPECT])
        self.assertEqual(self.sleep.call_args_list, [call(10), call(30)])

    def test_mismatch_never_rewrites_the_tag(self):
        other = "sha256:" + "b" * 64
        self.docker.side_effect = [PUSHED, result(f"Digest: {other}\n  Digest: {DIGEST}\n")]
        with self.assertRaisesRegex(RuntimeError, "mismatch"):
            publish.publish(IMAGE)
        self.assertEqual(self.commands(), [PUSH, INSPECT])
        self.sleep.assert_not_called()

    def test_missing_or_invalid_digest_fails_closed(self):
        for responses in ([result("Pushed")], [result(f"other: digest: {DIGEST}")],
                          [PUSHED, result("Digest: sha256:abcd")], [PUSHED, result("No digest")]):
            with self.subTest(responses=responses):
                self.docker.side_effect = responses
                with self.assertRaisesRegex(RuntimeError, "invalid"):
                    publish.publish(IMAGE)
                self.sleep.assert_not_called()
