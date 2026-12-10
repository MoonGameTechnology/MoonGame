"""Install the optional Averion context tools for the current Codex user (Linux)."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from urllib.parse import urlsplit

PINS = json.loads(Path(__file__).with_name("context-tools.lock.json").read_bytes())


def install_binary(path, arch, apply):
    pin = PINS[path.name]
    expected = pin["binarySha256"][arch]
    if path.is_file():
        with path.open("rb") as binary:
            if hashlib.file_digest(binary, "sha256").hexdigest() == expected and os.access(path, os.X_OK):
                return
    if not apply:
        raise ValueError(f"{path.name}: missing or differs from {pin['version']}")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as temp:
        target = Path(temp) / path.name
        url = pin["archive"].format(arch=arch)
        source = urlsplit(url)
        if source.scheme != "https" or source.netloc != "github.com":
            raise ValueError("Expected an HTTPS GitHub release URL")
        archive_path = Path(temp) / "release.tar.gz"
        subprocess.run(
            ["curl", "--disable", "--fail", "--silent", "--show-error", "--location",
             "--proto", "=https", "--proto-redir", "=https", "--max-time", "90",
             "--output", str(archive_path), "--", url],
            check=True,
        )
        with tarfile.open(archive_path, "r:gz") as archive:
            for member in archive:
                if member.name == path.name and member.isfile():
                    with target.open("wb") as out:
                        shutil.copyfileobj(archive.extractfile(member), out)
                    break
        with target.open("rb") as binary:
            if hashlib.file_digest(binary, "sha256").hexdigest() != expected:
                raise ValueError(f"{path.name}: release checksum mismatch")
        target.chmod(0o700)
        target.replace(path)


def server_blocks(root):
    # JSON basic strings and arrays of strings are also valid TOML.
    def quote(value):
        return json.dumps(str(value), ensure_ascii=False)

    return {
        "averion-memory": f'command = {quote(root / "bin/engram")}\n'
            'args = ["mcp", "--project", "averion", "--tools=mem_context,mem_search,mem_get_observation,mem_save"]\n'
            f'env = {{ ENGRAM_DATA_DIR = {quote(root / "memory")} }}',
        "averion-code": f'command = {quote(root / "bin/codebase-memory-mcp")}\n'
            'args = ["--ui=false"]\n'
            'enabled_tools = ["index_repository", "index_status", "list_projects", "search_graph", '
            '"trace_path", "search_code", "get_code_snippet", "get_file_outline", "detect_changes"]\n'
            f'env = {{ CBM_CACHE_DIR = {quote(root / "graph")} }}',
        "averion-docs": f'url = {quote(PINS["context7"]["url"])}',
    }


def additions(original, blocks):
    registered = tomllib.loads(original.decode()).get("mcp_servers", {})
    missing = []
    for name, body in blocks.items():
        desired = tomllib.loads(body)
        if name not in registered:
            missing.append(f"[mcp_servers.{name}]\n{body}\n")
        elif registered[name].get("enabled", True) is False or any(
            registered[name].get(key) != value for key, value in desired.items()
        ):
            raise ValueError(f"{name}: existing Codex settings differ; see docs/agent-tools.md")
    suffix = "".join("\n" + block for block in missing).encode()
    tomllib.loads((original + suffix).decode())
    return suffix


def setup(mode):
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    root = (base / "void-dominion-agent-tools/context").resolve()
    config = (Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "config.toml").resolve()
    blocks = server_blocks(root)
    if mode == "plan":
        print(f"Engram {PINS['engram']['version']}, codebase-memory-mcp {PINS['codebase-memory-mcp']['version']}, Context7")
        print(f"Binaries and local data: {root}\nCodex configuration: {config}")
        return
    arch = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine())
    if sys.platform != "linux" or not arch:
        raise ValueError("The pinned binaries support Linux x86_64 and aarch64")
    apply = mode == "apply"
    if apply:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        config.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Serialize repeated installs and keep credentials out of output and temporary files.
    with _dir_lock(config.parent):
        original = config.read_bytes() if config.exists() else b""
        suffix = additions(original, blocks)
        if suffix and not apply:
            raise ValueError("Missing Averion MCP configuration")
        for binary in ("engram", "codebase-memory-mcp"):
            install_binary(root / "bin" / binary, arch, apply)
        if suffix:
            with tempfile.NamedTemporaryFile(dir=config.parent, prefix=".averion-", delete=False) as out:
                temp = Path(out.name)
                out.write(original + suffix)
            try:
                if (config.read_bytes() if config.exists() else b"") != original:
                    raise ValueError("Codex configuration changed during setup; run again")
                if config.exists():
                    with tempfile.NamedTemporaryFile(dir=config.parent, prefix="config.before-averion-context-", suffix=".bak", delete=False) as backup:
                        backup.write(original)
                temp.replace(config)
            finally:
                temp.unlink(missing_ok=True)
    print("Verified averion-memory, averion-code and averion-docs.")


@contextmanager
def _dir_lock(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    for name in ("plan", "apply", "check"):
        group.add_argument("--" + name, action="store_const", const=name, dest="mode")
    try:
        setup(parser.parse_args().mode or "plan")
    except (OSError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
