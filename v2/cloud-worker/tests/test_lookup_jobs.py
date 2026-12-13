import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import unquote

from flask import Flask

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import lookup_jobs  # noqa: E402

ALICE, BOB = str(uuid.uuid4()), str(uuid.uuid4())
ALICE_PC, BOB_PC, OLD_PC = (str(uuid.uuid4()) for _ in range(3))
NEW = "20261130-lookup-1"


class FakeStore:
    """PostgREST 경로 중 이 모듈이 쓰는 형태만 흉내 내는 메모리 저장소."""

    def __init__(self):
        self.jobs, self.credentials, self.devices, self.views = [], [], [], []

    @staticmethod
    def _match(row, params):
        for key, value in params.items():
            if key in ("select", "order", "limit"):
                continue
            value = unquote(value)
            have = row.get(key)
            if value.startswith("eq."):
                if str(have) != value[3:]:
                    return False
            elif value.startswith("in.("):
                if str(have) not in value[4:-1].split(","):
                    return False
            elif value.startswith("gte."):
                if datetime.fromisoformat(str(have)) < datetime.fromisoformat(value[4:]):
                    return False
            elif value == "is.null":
                if have is not None:
                    return False
        return True

    def __call__(self, path, method="GET", body=None, prefer=None):
        table, _, query = path.partition("?")
        params = dict(item.split("=", 1) for item in query.split("&") if "=" in item)
        rows = {"nrc_cloud_credentials": self.credentials, "nrc_sync_devices": self.devices,
                "nrc_lookup_jobs": self.jobs, "nrc_subtree_views": self.views}[table]
        if method == "POST":
            row = {"id": str(uuid.uuid4()), "status": "QUEUED", "device_id": None, "result": None, "error": None,
                   "claimed_at": None, "created_at": datetime.now(timezone.utc).isoformat(), **body}
            rows.append(row)
            return [row]
        found = [row for row in rows if self._match(row, params)]
        if method == "PATCH":
            for row in found:
                row.update(body)
            return found if prefer == "return=representation" else None
        return found


class LookupJobTests(unittest.TestCase):
    def setUp(self):
        self.store = FakeStore()
        self.store.credentials.append({"owner_id": ALICE, "source_account_id": "alice-nrc"})
        self.woken = []

        def user_from_request():
            from flask import request
            token = request.headers.get("Authorization", "").replace("Bearer ", "")
            if not token:
                raise PermissionError("로그인이 필요합니다.")
            return {"id": token}

        def owned_device(user_id, device_id, active=True):
            for row in self.store.devices:
                if row["id"] == device_id and row["owner_id"] == user_id:
                    return row
            raise PermissionError("등록되지 않았거나 등록 해제된 PC입니다.")

        app = Flask(__name__)
        app.register_blueprint(lookup_jobs.create_lookup_blueprint({
            "user_from_request": user_from_request,
            "auth_status": lambda exc: 401,
            "admin_request": self.store,
            "owned_device": owned_device,
            "load_credentials": lambda owner, account: {"loginId": account, "password": "secret"},
            "is_online": lambda row: row.get("status") == "ONLINE",
            "wake": lambda: self.woken.append(1),
        }))
        self.client = app.test_client()

    def add_pc(self, device_id, owner, version=NEW, status="ONLINE"):
        self.store.devices.append({"id": device_id, "owner_id": owner, "status": status,
                                   "collector_version": version, "last_seen_at": "now", "revoked_at": None})

    def post(self, path, user, body=None):
        return self.client.post(path, json=body or {}, headers={"Authorization": f"Bearer {user}"})

    def get(self, path, user):
        return self.client.get(path, headers={"Authorization": f"Bearer {user}"})

    def request_lookup(self, user=ALICE, name="홍길동"):
        return self.post("/lookup/request", user, {"name": name, "payDate": "20261130"})

    def claim(self, user, device_id, version=NEW):
        return self.post("/worker/lookup/claim", user, {"deviceId": device_id, "collectorVersion": version})

    def test_request_needs_login_and_name(self):
        self.assertEqual(self.client.post("/lookup/request", json={"name": "홍"}).status_code, 401)
        self.add_pc(ALICE_PC, ALICE)
        self.assertEqual(self.post("/lookup/request", ALICE, {"name": "  "}).status_code, 400)
        self.assertEqual(self.post("/lookup/request", ALICE, {"name": "가" * 31}).status_code, 400)

    def test_request_without_approved_account(self):
        self.add_pc(ALICE_PC, ALICE)
        response = self.request_lookup(user=BOB)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.get_json()["code"], "NO_CREDENTIALS")

    def test_request_needs_a_new_enough_pc_online(self):
        self.add_pc(OLD_PC, ALICE, version="20261127-session-1")  # 옛 수집기만 켜져 있다
        response = self.request_lookup()
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["code"], "NO_LOOKUP_PC")
        self.assertEqual(self.store.jobs, [])  # 작업을 만들지 않는다 → 화면이 로컬 호출로 되돌아간다
        self.store.devices.clear()
        self.add_pc(ALICE_PC, ALICE, status="OFFLINE")
        self.assertEqual(self.request_lookup().status_code, 409)

    def test_request_and_status_flow(self):
        self.add_pc(ALICE_PC, ALICE)
        created = self.request_lookup().get_json()
        self.assertTrue(created["ok"])
        self.assertEqual(self.woken, [1])
        self.assertEqual(self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()["status"], "QUEUED")

        taken = self.claim(ALICE, ALICE_PC).get_json()["job"]
        self.assertEqual(taken["name"], "홍길동")
        self.assertEqual(taken["credentials"]["loginId"], "alice-nrc")
        self.assertEqual(self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()["status"], "RUNNING")

        result = {"name": "홍길동", "total": 12, "members": []}
        done = self.post("/worker/lookup/complete", ALICE, {"deviceId": ALICE_PC, "jobId": created["id"], "result": result})
        self.assertEqual(done.status_code, 200)
        final = self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()
        self.assertEqual((final["status"], final["result"]), ("DONE", result))

    def test_status_is_private_to_the_requester(self):
        self.add_pc(ALICE_PC, ALICE)
        created = self.request_lookup().get_json()
        self.assertEqual(self.get(f"/lookup/status?id={created['id']}", BOB).status_code, 404)
        self.assertEqual(self.get("/lookup/status?id=not-a-uuid", ALICE).status_code, 400)

    def test_old_collector_cannot_claim(self):
        self.add_pc(ALICE_PC, ALICE)
        self.add_pc(OLD_PC, BOB, version="20261127-session-1")
        self.request_lookup()
        self.assertIsNone(self.claim(BOB, OLD_PC, version="20261127-session-1").get_json()["job"])
        self.assertEqual(self.store.jobs[0]["status"], "QUEUED")

    def test_only_one_pc_gets_the_job(self):
        self.add_pc(ALICE_PC, ALICE)
        self.add_pc(BOB_PC, BOB)
        self.request_lookup()
        self.store.jobs[0]["created_at"] = (datetime.now(timezone.utc) - timedelta(seconds=30)).isoformat()
        self.assertIsNotNone(self.claim(BOB, BOB_PC).get_json()["job"])
        self.assertIsNone(self.claim(ALICE, ALICE_PC).get_json()["job"])

    def test_requesters_own_pc_goes_first_for_a_few_seconds(self):
        self.add_pc(ALICE_PC, ALICE)
        self.add_pc(BOB_PC, BOB)
        self.request_lookup()  # 방금 만든 작업
        self.assertIsNone(self.claim(BOB, BOB_PC).get_json()["job"])
        self.assertIsNotNone(self.claim(ALICE, ALICE_PC).get_json()["job"])
        self.assertEqual(self.store.jobs[0]["device_id"], ALICE_PC)

    def test_other_pc_takes_it_at_once_when_own_pc_is_off(self):
        self.add_pc(ALICE_PC, ALICE, status="OFFLINE")
        self.add_pc(BOB_PC, BOB)
        self.add_pc(OLD_PC, ALICE)  # 요청 허용용 최신 PC가 아니라 승인 확인만 통과시킨다
        self.store.devices[-1]["status"] = "OFFLINE"
        self.store.jobs.append({"id": str(uuid.uuid4()), "owner_id": ALICE, "name": "홍길동", "status": "QUEUED",
                                "source_account_id": "alice-nrc", "pay_date": None, "device_id": None,
                                "created_at": datetime.now(timezone.utc).isoformat()})
        self.assertIsNotNone(self.claim(BOB, BOB_PC).get_json()["job"])

    def test_claim_needs_an_owned_device(self):
        self.add_pc(ALICE_PC, ALICE)
        self.request_lookup()
        self.assertEqual(self.claim(BOB, ALICE_PC).status_code, 401)  # 남의 PC 번호로는 집지 못한다
        self.assertEqual(self.post("/worker/lookup/claim", ALICE, {"deviceId": "nope", "collectorVersion": NEW}).status_code, 400)

    def test_only_the_claiming_pc_can_finish(self):
        self.add_pc(ALICE_PC, ALICE)
        self.add_pc(BOB_PC, BOB)
        created = self.request_lookup().get_json()
        self.claim(ALICE, ALICE_PC)
        stranger = self.post("/worker/lookup/complete", BOB, {"deviceId": BOB_PC, "jobId": created["id"], "result": {"total": 1}})
        self.assertEqual(stranger.status_code, 401)
        self.assertEqual(self.store.jobs[0]["status"], "RUNNING")
        failed = self.post("/worker/lookup/complete", ALICE, {"deviceId": ALICE_PC, "jobId": created["id"], "error": "회원 없음"})
        self.assertEqual(failed.status_code, 200)
        final = self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()
        self.assertEqual((final["status"], final["message"]), ("ERROR", "회원 없음"))
        again = self.post("/worker/lookup/complete", ALICE, {"deviceId": ALICE_PC, "jobId": created["id"], "result": {"total": 9}})
        self.assertEqual(again.status_code, 401)  # 끝난 작업은 다시 바꾸지 못한다

    def test_queued_job_nobody_takes_times_out(self):
        self.add_pc(ALICE_PC, ALICE)
        created = self.request_lookup().get_json()
        self.store.jobs[0]["created_at"] = (datetime.now(timezone.utc) - timedelta(seconds=200)).isoformat()
        final = self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()
        self.assertEqual(final["status"], "ERROR")
        self.assertIn("받아 가지 않았습니다", final["message"])
        self.assertIsNone(self.claim(ALICE, ALICE_PC).get_json()["job"])  # 오래된 작업은 집지 않는다

    def test_running_job_without_result_times_out(self):
        self.add_pc(ALICE_PC, ALICE)
        created = self.request_lookup().get_json()
        self.claim(ALICE, ALICE_PC)
        self.store.jobs[0]["claimed_at"] = (datetime.now(timezone.utc) - timedelta(seconds=300)).isoformat()
        final = self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()
        self.assertEqual(final["status"], "ERROR")
        self.assertIn("시간 안에", final["message"])

    def test_too_many_active_requests(self):
        self.add_pc(ALICE_PC, ALICE)
        for _ in range(lookup_jobs.LOOKUP_MAX_ACTIVE):
            self.assertEqual(self.request_lookup().status_code, 200)
        self.assertEqual(self.request_lookup().status_code, 429)


    # ── 기준 회원 계보(kind='subtree') ──
    SUBTREE_PC = "20261213-subtree-1"

    def request_subtree(self, user=ALICE, user_id="*928695", rank_cd="10", name="김문경"):
        return self.post("/lookup/request", user, {"kind": "subtree", "userId": user_id, "rankCd": rank_cd, "name": name})

    def test_subtree_request_needs_a_valid_member_number(self):
        self.add_pc(ALICE_PC, ALICE, version=self.SUBTREE_PC)
        self.assertEqual(self.request_subtree(user_id="abc").status_code, 400)
        self.assertEqual(self.request_subtree(user_id="1" * 13).status_code, 400)

    def test_subtree_needs_a_subtree_capable_pc_and_has_no_local_fallback_code(self):
        self.add_pc(ALICE_PC, ALICE)  # 이름 찾기만 되는 수집기(20261130)
        response = self.request_subtree()
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["code"], "NO_SUBTREE_PC")
        self.assertEqual(self.store.jobs, [])

    def test_subtree_job_is_stored_and_handed_out_with_its_target(self):
        self.add_pc(ALICE_PC, ALICE, version=self.SUBTREE_PC)
        created = self.request_subtree().get_json()
        job = self.store.jobs[0]
        self.assertEqual((job["kind"], job["target_user_id"], job["target_rank_cd"], job["name"]),
                         ("subtree", "928695", "10", "김문경"))
        taken = self.claim(ALICE, ALICE_PC, version=self.SUBTREE_PC).get_json()["job"]
        self.assertEqual((taken["id"], taken["kind"], taken["userId"], taken["rankCd"]),
                         (created["id"], "subtree", "928695", "10"))

    def test_finished_subtree_is_saved_as_a_view(self):
        self.add_pc(ALICE_PC, ALICE, version=self.SUBTREE_PC)
        created = self.request_subtree().get_json()
        self.claim(ALICE, ALICE_PC, version=self.SUBTREE_PC)
        result = {"sourceAccountId": "acct1", "rootId": "928695", "rootName": "김문경",
                  "rstLst": [{"userId": "928695"}], "members": [], "total": 1, "salesCount": 0}
        done = self.post("/worker/lookup/complete", ALICE, {"deviceId": ALICE_PC, "jobId": created["id"], "result": result})
        self.assertEqual(done.status_code, 200)
        self.assertEqual(len(self.store.views), 1)
        view = self.store.views[0]
        self.assertEqual((view["owner_id"], view["root_id"], view["root_name"]), (ALICE, "928695", "김문경"))

    def test_member_job_keeps_its_old_shape(self):
        self.add_pc(ALICE_PC, ALICE)
        self.request_lookup()
        self.assertNotIn("kind", self.store.jobs[0])  # SQL 적용 전 DB에도 그대로 넣을 수 있다
        self.assertNotIn("kind", self.claim(ALICE, ALICE_PC).get_json()["job"])

    def test_lookup_only_collector_skips_subtree_jobs_but_takes_member_jobs(self):
        self.add_pc(ALICE_PC, ALICE, version=self.SUBTREE_PC)
        self.add_pc(BOB_PC, BOB)  # 이름 찾기만 되는 수집기
        self.request_subtree()
        self.request_lookup()
        for job in self.store.jobs:
            job["created_at"] = (datetime.now(timezone.utc) - timedelta(seconds=30)).isoformat()
        taken = self.claim(BOB, BOB_PC).get_json()["job"]
        self.assertEqual(taken["name"], "홍길동")
        self.assertEqual(self.store.jobs[0]["status"], "QUEUED")

    def test_subtree_job_gets_a_longer_run_limit(self):
        self.add_pc(ALICE_PC, ALICE, version=self.SUBTREE_PC)
        created = self.request_subtree().get_json()
        self.claim(ALICE, ALICE_PC, version=self.SUBTREE_PC)
        self.store.jobs[0]["claimed_at"] = (datetime.now(timezone.utc) - timedelta(seconds=300)).isoformat()
        self.assertEqual(self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()["status"], "RUNNING")
        self.store.jobs[0]["claimed_at"] = (datetime.now(timezone.utc) - timedelta(seconds=500)).isoformat()
        self.assertEqual(self.get(f"/lookup/status?id={created['id']}", ALICE).get_json()["status"], "ERROR")

if __name__ == "__main__":
    unittest.main()
