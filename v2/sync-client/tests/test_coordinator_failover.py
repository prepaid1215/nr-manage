import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import queue_worker as worker

RENDER = "https://nrc-sync-cloud-sg.onrender.com"
RAILWAY = "https://nr-manage-production.up.railway.app"


class CoordinatorFailoverTests(unittest.TestCase):
    def setUp(self):
        worker._invalidate_coordinator()

    def tearDown(self):
        worker._invalidate_coordinator()

    def test_render_first_when_healthy(self):
        with mock.patch.object(worker, "_json_request", return_value={"ok": True, "configured": True}) as call:
            self.assertEqual(worker._select_coordinator(), RENDER)
            # 선택은 캐시돼서 매번 /health를 확인하지 않는다.
            self.assertEqual(worker._select_coordinator(), RENDER)
        call.assert_called_once_with(f"{RENDER}/health", timeout=4)

    def test_falls_back_to_railway_when_render_unreachable(self):
        with mock.patch.object(worker, "_json_request", side_effect=RuntimeError("서버 연결 실패")):
            self.assertEqual(worker._select_coordinator(), RAILWAY)

    def test_unconfigured_render_is_not_selected(self):
        with mock.patch.object(worker, "_json_request", return_value={"ok": True, "configured": False}):
            self.assertEqual(worker._select_coordinator(), RAILWAY)

    def test_safe_request_retries_on_other_coordinator(self):
        calls = []

        def fake(url, method="GET", body=None, headers=None, timeout=60):
            calls.append(url)
            if url.endswith("/health"):
                return {"ok": True, "configured": True}
            if url.startswith(RENDER):
                raise RuntimeError("서버 연결 실패")
            return {"ok": True, "credentials": []}

        with mock.patch.object(worker, "_json_request", side_effect=fake):
            result = worker.coordinator_json("/credentials/reveal", headers={"Authorization": "Bearer x"})
        self.assertEqual(result, {"ok": True, "credentials": []})
        self.assertEqual(calls[-1], f"{RAILWAY}/credentials/reveal")

    def test_server_error_is_not_retried_on_other_coordinator(self):
        def fake(url, method="GET", body=None, headers=None, timeout=60):
            if url.endswith("/health"):
                return {"ok": True, "configured": True}
            raise worker.ServerError(401, "unauthorized")

        with mock.patch.object(worker, "_json_request", side_effect=fake) as call:
            with self.assertRaises(worker.ServerError):
                worker.coordinator_json("/credentials/reveal")
        self.assertEqual(call.call_count, 2)  # /health + Render 한 번만


if __name__ == "__main__":
    unittest.main()
