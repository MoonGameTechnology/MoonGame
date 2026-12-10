"""Regression tests for installing context tools over an existing workstation profile."""

import hashlib
import importlib.util
import io
import os
from pathlib import Path
import tarfile
import tempfile
import tomllib
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("setup_context", Path(__file__).with_name("setup-context-tools.py"))
setup_context = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup_context)


class ContextSetupTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.config = self.root / "codex/config.toml"
        self.config.parent.mkdir()
        self.env = patch.dict(os.environ, {"CODEX_HOME": str(self.config.parent), "XDG_DATA_HOME": str(self.root / "data")})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_existing_config_and_credential_survive_install_and_rerun(self):
        original = b'# preserved\n[mcp_servers.browser]\nurl = "https://example.test"\nbearer_token_env_var = "TEST_KEY"\n[profiles.work]\nmodel = "test"\n'
        self.config.write_bytes(original)
        with patch.object(setup_context, "install_binary"):
            setup_context.setup("apply")
            installed = self.config.read_bytes()
            self.assertTrue(installed.startswith(original))
            self.assertEqual(len(tomllib.loads(installed.decode())["mcp_servers"]), 4)
            setup_context.setup("apply")
            setup_context.setup("check")
        self.assertEqual(self.config.read_bytes(), installed)
        backups = list(self.config.parent.glob("*.bak"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), original)
        self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)

    def test_name_conflict_and_invalid_toml_leave_profile_intact(self):
        for original in [b'[mcp_servers.averion-memory]\ncommand="custom"\n', b"[broken"]:
            self.config.write_bytes(original)
            with self.assertRaises(ValueError), patch.object(setup_context, "install_binary") as install:
                setup_context.setup("apply")
            self.assertEqual(self.config.read_bytes(), original)
            install.assert_not_called()

    def test_rejects_non_release_url_before_download(self):
        for url in ["file:///tmp/archive", "http://github.com/archive", "https://github.com.example/archive"]:
            pin = {"archive": url, "binarySha256": {"amd64": "unused"}}
            with self.subTest(url=url), patch.dict(setup_context.PINS, {"engram": pin}), patch.object(setup_context.subprocess, "run") as download:
                with self.assertRaisesRegex(ValueError, "HTTPS GitHub"):
                    setup_context.install_binary(self.root / "engram", "amd64", True)
                download.assert_not_called()

    def test_bad_release_keeps_previous_executable(self):
        binary = self.root / "engram"
        binary.write_bytes(b"old")
        archive = self.root / "release.tgz"
        with tarfile.open(archive, "w:gz") as tgz:
            member = tarfile.TarInfo("engram")
            member.size = 3
            tgz.addfile(member, io.BytesIO(b"bad"))
        pin = {"archive": "https://github.com/example/tool/releases/download/v1/test.tgz", "binarySha256": {"amd64": hashlib.sha256(b"good").hexdigest()}}
        def download(args, *, check):
            Path(args[args.index("--output") + 1]).write_bytes(archive.read_bytes())

        with patch.dict(setup_context.PINS, {"engram": pin}), patch.object(setup_context.subprocess, "run", download), self.assertRaisesRegex(ValueError, "checksum"):
            setup_context.install_binary(binary, "amd64", True)
        self.assertEqual(binary.read_bytes(), b"old")


if __name__ == "__main__":
    unittest.main()
