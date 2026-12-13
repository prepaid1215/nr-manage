import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import mac_update  # noqa: E402
import platform_paths  # noqa: E402
from sync_version import APP_RELEASE, COLLECTOR_VERSION  # noqa: E402


def make_archive(files, top="nr-manage-main"):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, text in files.items():
            data = text.encode("utf-8")
            info = tarfile.TarInfo(f"{top}/{name}")
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def version_text(release, version="20991231-test-1"):
    return f'APP_RELEASE = {release}\nCOLLECTOR_VERSION = "{version}"\n'


class Gate:
    def __init__(self, allow=True):
        self.allow, self.active, self.paused, self.resumed = allow, 0, 0, 0

    def pause(self):
        self.paused += 1
        return self.allow

    def resume(self):
        self.resumed += 1


class PlatformPathTests(unittest.TestCase):
    def test_home_override_wins(self):
        with mock.patch.dict(os.environ, {"NRCSYNC_HOME": "/tmp/nrc-x"}):
            self.assertEqual(platform_paths.data_root(), Path("/tmp/nrc-x"))

    def test_mac_default_is_application_support(self):
        # 환경 변수를 통째로 지우면 Windows에서 홈 폴더(USERPROFILE)를 못 찾으므로 NRCSYNC_HOME만 뺀다.
        env = {k: v for k, v in os.environ.items() if k != "NRCSYNC_HOME"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(platform_paths.sys, "platform", "darwin"):
            self.assertEqual(platform_paths.data_root(), Path.home() / "Library" / "Application Support" / "NRCSync")
            self.assertFalse(platform_paths.is_mac_install())
        with mock.patch.dict(os.environ, {"NRCSYNC_HOME": "/x"}), mock.patch.object(platform_paths.sys, "platform", "darwin"):
            self.assertTrue(platform_paths.is_mac_install())

    def test_windows_default_is_unchanged(self):
        env = {k: v for k, v in os.environ.items() if k != "NRCSYNC_HOME"}
        env["LOCALAPPDATA"] = r"C:\Users\a\AppData\Local"
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(platform_paths.sys, "platform", "win32"):
            self.assertEqual(platform_paths.data_root(), Path(r"C:\Users\a\AppData\Local") / "NRCSync")
            self.assertFalse(platform_paths.is_mac_install())


class ExtractTests(unittest.TestCase):
    def test_only_sync_client_files_without_exe_or_escapes(self):
        archive = make_archive({
            "v2/sync-client/api.py": "print('api')",
            "v2/sync-client/sync_version.py": version_text(1),
            "v2/sync-client/mac/launcher.py": "x",
            "v2/sync-client/installer/NRCSync.exe": "big",
            "v2/sync-client/../../evil.py": "bad",
            "v2/frontend/index.html": "web",
        })
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "app.new"
            count = mac_update.extract_sync_client(archive, target)
            names = sorted(p.relative_to(target).as_posix() for p in target.rglob("*") if p.is_file())
        self.assertEqual(names, ["api.py", "mac/launcher.py", "sync_version.py"])
        self.assertEqual(count, 3)

    def test_archive_without_collector_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(ValueError):
            mac_update.extract_sync_client(make_archive({"v2/frontend/a.js": "x"}), Path(tmp) / "n")

    def test_parse_release(self):
        self.assertEqual(mac_update.parse_release(version_text(2026121301, "v1")), (2026121301, "v1"))
        with self.assertRaises(ValueError):
            mac_update.parse_release("nothing")


class UpdaterTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "venv").mkdir()
        app = self.root / "app"
        (app / "mac").mkdir(parents=True)
        (app / "api.py").write_text("old")
        (app / "mac" / "requirements-mac.txt").write_bytes(b"flask\n")
        self.exits = []
        self.runs = []

    def updater(self, remote_release, archive=None, manifest=None, gate=None, run=None):
        newer = remote_release
        archive = archive or make_archive({
            "v2/sync-client/api.py": "new",
            "v2/sync-client/sync_version.py": version_text(newer),
            "v2/sync-client/mac/launcher.py": "launcher-new",
            "v2/sync-client/mac/requirements-mac.txt": "flask\n",
        })

        def get(url, limit=None, timeout=None):
            if url == mac_update.MANIFEST_URL:
                return json.dumps(manifest or {"release": 1}).encode()
            if url == mac_update.VERSION_URL:
                return version_text(remote_release).encode()
            if url == mac_update.ARCHIVE_URL:
                return archive
            raise AssertionError(url)

        def default_run(args, **kwargs):
            self.runs.append(args)
            return subprocess.CompletedProcess(args, 0)

        return mac_update.MacSourceUpdater(root=self.root, python="/venv/python", gate=gate or Gate(), get=get,
                                           run=run or default_run, exit_process=self.exits.append)

    def test_current_version_does_nothing(self):
        updater = self.updater(APP_RELEASE)
        self.assertFalse(updater.check_once())
        self.assertEqual(updater.snapshot()["status"], "current")
        self.assertEqual((self.root / "app" / "api.py").read_text(), "old")

    def test_newer_version_is_tested_swapped_and_restarted(self):
        gate = Gate()
        updater = self.updater(APP_RELEASE + 1, gate=gate)
        self.assertTrue(updater.check_once())
        self.assertEqual((self.root / "app" / "api.py").read_text(), "new")
        self.assertEqual((self.root / "app.prev" / "api.py").read_text(), "old")
        self.assertEqual((self.root / "launcher.py").read_text(), "launcher-new")
        state = json.loads((self.root / "update-state.json").read_text())
        self.assertEqual((state["pendingRelease"], state["boots"]), (APP_RELEASE + 1, 0))
        self.assertEqual(self.exits, [0])
        self.assertEqual((gate.paused, gate.resumed), (1, 1))
        # 요구 패키지가 같으면 설치하지 않고, import 확인만 한다.
        self.assertEqual(len(self.runs), 1)
        self.assertIn("import scraper", self.runs[0][2])

    def test_changed_requirements_are_installed_first(self):
        archive = make_archive({
            "v2/sync-client/api.py": "new",
            "v2/sync-client/sync_version.py": version_text(APP_RELEASE + 1),
            "v2/sync-client/mac/requirements-mac.txt": "flask\nnewlib\n",
        })
        self.updater(APP_RELEASE + 1, archive=archive).check_once()
        self.assertEqual(self.runs[0][1:4], ["-m", "pip", "install"])

    def test_broken_new_code_is_not_installed_and_skipped_for_a_day(self):
        def run(args, **kwargs):
            raise subprocess.CalledProcessError(1, args)
        updater = self.updater(APP_RELEASE + 1, run=run)
        with self.assertRaises(subprocess.CalledProcessError):
            updater.check_once()
        self.assertEqual((self.root / "app" / "api.py").read_text(), "old")
        self.assertFalse((self.root / "app.new").exists())
        self.assertFalse(self.updater(APP_RELEASE + 1).check_once())
        self.assertEqual(self.exits, [])

    def test_busy_collector_defers(self):
        updater = self.updater(APP_RELEASE + 1, gate=Gate(allow=False))
        self.assertFalse(updater.check_once())
        self.assertEqual((self.root / "app" / "api.py").read_text(), "old")
        self.assertEqual(updater.snapshot()["status"], "deferred")

    def test_disabled_manifest_pauses_updates(self):
        updater = self.updater(APP_RELEASE + 1, manifest={"disabled": True})
        self.assertFalse(updater.check_once())
        self.assertEqual(updater.snapshot()["status"], "paused")

    def test_stale_archive_is_rejected(self):
        archive = make_archive({"v2/sync-client/api.py": "x", "v2/sync-client/sync_version.py": version_text(APP_RELEASE)})
        with self.assertRaises(ValueError):
            self.updater(APP_RELEASE + 1, archive=archive).check_once()
        self.assertEqual((self.root / "app" / "api.py").read_text(), "old")

    def test_not_installed_without_venv(self):
        (self.root / "venv").rmdir()
        self.assertFalse(self.updater(APP_RELEASE + 1).check_once())

    def test_mark_started_clears_pending_for_this_release(self):
        (self.root / "update-state.json").write_text(json.dumps({"pendingRelease": APP_RELEASE, "boots": 2}))
        self.updater(APP_RELEASE).mark_started()
        state = json.loads((self.root / "update-state.json").read_text())
        self.assertIsNone(state["pendingRelease"])
        self.assertEqual(state["installedRelease"], APP_RELEASE)


class LauncherTests(unittest.TestCase):
    def run_launcher(self, root, state):
        (root / "update-state.json").write_text(json.dumps(state))
        launcher = (HERE / "mac" / "launcher.py").read_text(encoding="utf-8")
        namespace = {"__name__": "launcher_test"}
        exec(compile(launcher, "launcher.py", "exec"), namespace)
        with mock.patch.dict(os.environ, {"NRCSYNC_HOME": str(root)}), \
                mock.patch.object(namespace["os"], "execv") as execv, \
                mock.patch.object(namespace["os"], "chdir"):
            namespace["main"]()
        return execv, json.loads((root / "update-state.json").read_text())

    def setup_root(self, tmp):
        root = Path(tmp)
        (root / "app").mkdir()
        (root / "app" / "api.py").write_text("new")
        (root / "app.prev").mkdir()
        (root / "app.prev" / "api.py").write_text("old")
        return root

    def test_counts_boots_while_the_new_version_is_unconfirmed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.setup_root(tmp)
            execv, state = self.run_launcher(root, {"pendingRelease": 5, "boots": 1})
            self.assertEqual(state["boots"], 2)
            self.assertEqual((root / "app" / "api.py").read_text(), "new")
            self.assertTrue(execv.call_args.args[1][1].endswith("api.py"))

    def test_rolls_back_after_repeated_crashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.setup_root(tmp)
            _, state = self.run_launcher(root, {"pendingRelease": 5, "boots": 3})
            self.assertEqual((root / "app" / "api.py").read_text(), "old")
            self.assertEqual((root / "app.failed" / "api.py").read_text(), "new")
            self.assertEqual((state["failedRelease"], state["pendingRelease"]), (5, None))

    def test_normal_start_leaves_state_alone(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.setup_root(tmp)
            _, state = self.run_launcher(root, {"installedRelease": 4})
            self.assertEqual(state, {"installedRelease": 4})


@unittest.skipIf(os.name == "nt", "posix lock")
class PosixLockTests(unittest.TestCase):
    def test_second_instance_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            code = ("import sys; sys.path.insert(0, sys.argv[1]); import auto_update; "
                    "print(auto_update.take_instance_lock())")
            env = {**os.environ, "NRCSYNC_HOME": tmp}
            first = subprocess.Popen([sys.executable, "-c", code + "; import time; time.sleep(3)", str(HERE)],
                                     env=env, stdout=subprocess.PIPE, text=True)
            import time
            time.sleep(1.0)
            second = subprocess.run([sys.executable, "-c", code, str(HERE)], env=env, capture_output=True, text=True)
            first_out = first.communicate()[0]
            self.assertEqual(first_out.strip(), "True")
            self.assertEqual(second.stdout.strip(), "False")


if __name__ == "__main__":
    unittest.main()
