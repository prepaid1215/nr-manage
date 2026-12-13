import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scraper
from scraper import _subtree_root_first, subtree_member_sales


class SubtreeRootTests(unittest.TestCase):
    def test_puts_the_target_member_first(self):
        rows = [{"userId": "1"}, {"userId": "2"}, {"userId": "3"}]
        self.assertEqual([r["userId"] for r in _subtree_root_first(rows, "2")], ["2", "1", "3"])

    def test_response_for_someone_else_is_rejected(self):
        self.assertIsNone(_subtree_root_first([{"userId": "1"}], "9"))
        self.assertIsNone(_subtree_root_first([], "9"))


class SubtreeSalesTests(unittest.TestCase):
    def setUp(self):
        for patcher in (mock.patch.object(scraper, "open_page"),
                        mock.patch.object(scraper, "read_search_context",
                                          return_value={"myUserId": "893496", "myRankCd": "35", "payDate": "20261213"})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_reads_top_levels_first_within_the_limit_and_skips_failures(self):
        rows = [{"userId": "3", "lv": 2, "rankName": "회원"}, {"userId": "1", "lv": 0, "rankName": "GD"},
                {"userId": "2", "lv": 1, "rankName": "DT"}]
        calls = []

        def sales(page, ctx, user_id, rank_cd, name=""):
            calls.append((user_id, rank_cd))
            if user_id == "2":
                raise ValueError("응답 없음")
            return {"memberNo": "*" + user_id, "userName": "x", "maxPv": 10, "minPv": 5, "ordPv": 1}

        with mock.patch.object(scraper, "fetch_member_sales", side_effect=sales):
            members = subtree_member_sales(None, rows, limit=2)
        self.assertEqual(calls, [("1", "25"), ("2", "20")])
        self.assertEqual(members, [{"userId": "1", "dormant": False, "status": "1", "maxPv": 10, "minPv": 5, "ordPv": 1}])

    def test_without_my_member_number_sales_are_skipped(self):
        with mock.patch.object(scraper, "read_search_context", return_value={}), \
                mock.patch.object(scraper, "fetch_member_sales") as fetch:
            self.assertEqual(subtree_member_sales(None, [{"userId": "1"}]), [])
        fetch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
