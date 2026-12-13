import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import queue_worker as worker

DEVICE = {"id": "9265482d-d9e8-4457-97e6-07754890db23", "revoked": False}
JOB = {"id": "0ad8a395-1111-2222-3333-444444444444", "name": "홍길동", "payDate": "20261130",
       "sourceAccountId": "acct1", "credentials": {"loginId": "acct1", "password": "pw-secret"}}


class ClaimLookupTests(unittest.TestCase):
    def setUp(self):
        worker._lookup_state["checkedAt"] = 0.0
        for patcher in (mock.patch.object(worker, "_load_device", return_value=dict(DEVICE)),
                        mock.patch.object(worker.time, "sleep")):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_sends_device_and_collector_version(self):
        with mock.patch.object(worker, "_coordinator", return_value={"ok": True, "job": JOB}) as call:
            self.assertEqual(worker.claim_lookup_job(), JOB)
        call.assert_called_once_with("/worker/lookup/claim",
                                     {"deviceId": DEVICE["id"], "collectorVersion": worker.COLLECTOR_VERSION})

    def test_no_job_returns_none(self):
        with mock.patch.object(worker, "_coordinator", return_value={"ok": True, "job": None}):
            self.assertIsNone(worker.claim_lookup_job())

    def test_is_throttled_between_checks(self):
        with mock.patch.object(worker, "_coordinator", return_value={"ok": True, "job": None}) as call:
            worker.claim_lookup_job()
            worker.claim_lookup_job()
        self.assertEqual(call.call_count, 1)

    def test_revoked_or_unregistered_pc_does_not_ask(self):
        with mock.patch.object(worker, "_coordinator") as call:
            with mock.patch.object(worker, "_load_device", return_value={**DEVICE, "revoked": True}):
                self.assertIsNone(worker.claim_lookup_job())
            with mock.patch.object(worker, "_load_device", return_value=None):
                self.assertIsNone(worker.claim_lookup_job())
        call.assert_not_called()

    def test_server_errors_do_not_stop_sales_collection(self):
        # 서버가 아직 새 경로를 모르는 배포 순서에서도 매출 수집 루프가 죽지 않아야 한다.
        with mock.patch.object(worker, "_coordinator", side_effect=worker.ServerError(404, "Not Found")):
            self.assertIsNone(worker.claim_lookup_job())

    def test_reregister_signal_still_propagates(self):
        with mock.patch.object(worker, "_coordinator", side_effect=worker.ReregisterNeeded("dead")):
            with self.assertRaises(worker.ReregisterNeeded):
                worker.claim_lookup_job()


class ProcessLookupTests(unittest.TestCase):
    def setUp(self):
        for patcher in (mock.patch.object(worker, "_load_device", return_value=dict(DEVICE)),
                        mock.patch.object(worker.time, "sleep"),
                        mock.patch.object(worker, "log_event")):
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_job(self, lookup, coordinator=None):
        coordinator = coordinator or mock.Mock(return_value={"ok": True})
        with mock.patch.object(worker, "run_member_lookup", lookup), \
                mock.patch.object(worker, "_coordinator", coordinator):
            worker.process_lookup_job(JOB)
        return coordinator

    def test_uploads_result_in_the_same_shape_as_the_local_lookup(self):
        found = {"name": "홍길동", "payDate": "20261130", "total": 12, "members": [{"role": "본"}]}
        lookup = mock.Mock(return_value=found)
        coordinator = self.run_job(lookup)
        lookup.assert_called_once_with("홍길동", "acct1", "pw-secret", "20261130", session=worker.LOOKUP_SESSION)
        coordinator.assert_called_once_with("/worker/lookup/complete", {
            "deviceId": DEVICE["id"], "jobId": JOB["id"], "result": {"sourceAccountId": "acct1", **found}})

    def test_not_found_is_reported_as_an_error(self):
        coordinator = self.run_job(mock.Mock(side_effect=ValueError("'홍길동' 회원을 찾지 못했습니다.")))
        body = coordinator.call_args.args[1]
        self.assertEqual(body["error"], "'홍길동' 회원을 찾지 못했습니다.")
        self.assertNotIn("result", body)

    def test_unexpected_failure_is_reported_without_credentials(self):
        coordinator = self.run_job(mock.Mock(side_effect=RuntimeError("브라우저 시작 실패")))
        body = coordinator.call_args.args[1]
        self.assertIn("브라우저 시작 실패", body["error"])
        self.assertNotIn("pw-secret", str(body))

    def test_upload_is_retried_and_then_given_up_quietly(self):
        coordinator = mock.Mock(side_effect=worker.ServerError(502, "Bad Gateway"))
        self.run_job(mock.Mock(return_value={"name": "홍길동", "payDate": "", "total": 0, "members": []}), coordinator)
        self.assertEqual(coordinator.call_count, 3)

    def test_log_never_contains_the_password(self):
        with mock.patch.object(worker, "run_member_lookup", mock.Mock(side_effect=ValueError("없음"))), \
                mock.patch.object(worker, "_coordinator", mock.Mock(return_value={"ok": True})):
            worker.process_lookup_job(JOB)
        logged = " ".join(str(call.args[0]) for call in worker.log_event.call_args_list)
        self.assertNotIn("pw-secret", logged)


    def test_subtree_job_runs_the_subtree_lookup(self):
        job = {**JOB, "kind": "subtree", "userId": "928695", "rankCd": "10", "name": "김문경"}
        found = {"kind": "subtree", "rootId": "928695", "rstLst": [{"userId": "928695"}], "members": []}
        subtree = mock.Mock(return_value=found)
        member = mock.Mock()
        coordinator = mock.Mock(return_value={"ok": True})
        with mock.patch.object(worker, "run_subtree_lookup", subtree), \
                mock.patch.object(worker, "run_member_lookup", member), \
                mock.patch.object(worker, "_coordinator", coordinator):
            worker.process_lookup_job(job)
        subtree.assert_called_once_with("928695", "10", "김문경", "acct1", "pw-secret", session=worker.LOOKUP_SESSION)
        member.assert_not_called()
        coordinator.assert_called_once_with("/worker/lookup/complete", {
            "deviceId": DEVICE["id"], "jobId": JOB["id"], "result": {"sourceAccountId": "acct1", **found}})

if __name__ == "__main__":
    unittest.main()
