import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import lookup_jobs  # noqa: E402

JOB = {"owner_id": "u1", "source_account_id": "acct1", "name": "김일일", "target_user_id": "2000000", "target_rank_cd": "25"}
RESULT = {"sourceAccountId": "acct1", "rootId": "2000000", "rootName": "김일일", "payDate": "20261213",
          "rstLst": [{"userId": "2000000"}, {"userId": "2000001"}], "members": [{"userId": "2000000"}], "total": 2, "salesCount": 1}


class SubtreeViewRowTests(unittest.TestCase):
    def test_row_shape(self):
        row = lookup_jobs.subtree_view_row(JOB, RESULT)
        self.assertEqual((row["owner_id"], row["source_account_id"], row["root_id"]), ("u1", "acct1", "2000000"))
        self.assertEqual(row["root_name"], "김일일")
        self.assertEqual(row["rank_cd"], "25")
        self.assertEqual((row["total"], row["sales_count"]), (2, 1))
        self.assertTrue(row["auto_refresh"])

    def test_empty_result_is_not_saved(self):
        self.assertIsNone(lookup_jobs.subtree_view_row(JOB, {"rstLst": []}))
        self.assertIsNone(lookup_jobs.subtree_view_row({**JOB, "target_user_id": ""}, {"rstLst": [{"userId": "x"}]}))


class PlanRefreshTests(unittest.TestCase):
    now = datetime(2026, 12, 14, 0, 0, tzinfo=timezone.utc)

    def view(self, owner, root, hours_ago):
        return {"owner_id": owner, "root_id": root, "root_name": f"이름{root}", "source_account_id": "a",
                "rank_cd": None, "fetched_at": (self.now - timedelta(hours=hours_ago)).isoformat()}

    def test_only_old_and_not_already_queued(self):
        views = [self.view("u1", "1", 30), self.view("u1", "2", 5), self.view("u1", "3", 25)]
        plan = lookup_jobs.plan_subtree_refresh(views, [{"owner_id": "u1", "target_user_id": "3"}], self.now)
        self.assertEqual([j["target_user_id"] for j in plan], ["1"])
        self.assertTrue(plan[0]["background"])
        self.assertEqual(plan[0]["kind"], "subtree")

    def test_per_owner_cap_and_oldest_first(self):
        views = [self.view("u1", str(i), 21 + i) for i in range(lookup_jobs.SUBTREE_REFRESH_PER_OWNER + 5)]
        plan = lookup_jobs.plan_subtree_refresh(views, [], self.now)
        self.assertEqual(len(plan), lookup_jobs.SUBTREE_REFRESH_PER_OWNER)
        self.assertEqual(plan[0]["target_user_id"], str(lookup_jobs.SUBTREE_REFRESH_PER_OWNER + 4))

    def test_refresh_creates_jobs_and_wakes(self):
        calls = []

        def admin(path, method="GET", body=None, prefer=None):
            calls.append((path.split("?")[0], method, body))
            if path.startswith("nrc_subtree_views"):
                return [self.view("u1", "1", 48)]
            if method == "GET":
                return []
            return None

        wake = mock.Mock()
        self.assertEqual(lookup_jobs.refresh_subtrees(admin, wake), 1)
        posted = [c for c in calls if c[1] == "POST"]
        self.assertEqual(posted[0][0], "nrc_lookup_jobs")
        self.assertEqual(posted[0][2]["target_user_id"], "1")
        wake.assert_called_once()

    def test_refresh_skips_duplicate_blocked_by_unique_index(self):
        # 코디네이터 둘(Render·Railway)이 같은 순간 만들면 DB가 409로 막는다. 오류로 올리지 않는다.
        def admin(path, method="GET", body=None, prefer=None):
            if path.startswith("nrc_subtree_views"):
                return [self.view("u1", "1", 48)]
            if method == "GET":
                return []
            if method == "POST":
                raise RuntimeError("Supabase 요청 실패(409): duplicate key value violates unique constraint")
            return None

        wake = mock.Mock()
        self.assertEqual(lookup_jobs.refresh_subtrees(admin, wake), 0)
        wake.assert_not_called()


if __name__ == "__main__":
    unittest.main()
