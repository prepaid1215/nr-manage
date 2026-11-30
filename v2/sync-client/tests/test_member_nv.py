import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scraper

ROWS = [
    {"userId": "1000001", "userName": "염규현", "rankName": "GD", "status": "1"},
    {"userId": "1000002", "userName": "유진영", "rankName": "GD", "status": "1"},
]
GOOD = {"rstSalesMap": {"ordPv": "5", "maxPv": "1,200", "minPv": "300", "rankNewName": "GD", "rankMaxName": "GD"}}


class MemberNvTests(unittest.TestCase):
    def run_nv(self, responses, search=None):
        page = mock.Mock()
        page.evaluate.return_value = "20261130"
        with mock.patch.object(scraper, "open_page"), mock.patch.object(scraper.time, "sleep"), \
                mock.patch.object(scraper, "_post_json", side_effect=responses), \
                mock.patch.object(scraper, "scrape_member_by_search", return_value=search) as by_search:
            return scraper.scrape_member_nv(page, ROWS), by_search

    def test_normal_responses_are_read(self):
        members, by_search = self.run_nv([GOOD, GOOD])
        self.assertEqual(members[1]["maxPv"], 1200)
        by_search.assert_not_called()

    def test_empty_sales_map_is_retried_before_giving_up(self):
        members, by_search = self.run_nv([GOOD, {"rstSalesMap": {}}, GOOD])
        self.assertEqual(members[1]["maxPv"], 1200)
        by_search.assert_not_called()

    def test_empty_sales_map_falls_back_to_search_instead_of_silent_zero(self):
        view = {"ordPv": 7, "maxPv": 900, "minPv": 100, "rankNewName": "GD", "rankMaxName": "GD",
                "lineMetricsVersion": 2, "lineMetricsAvailable": {}, "lineMetricsFound": False}
        members, by_search = self.run_nv([GOOD, {}, {}], search=view)
        self.assertEqual(members[1]["maxPv"], 900)
        by_search.assert_called_once()


if __name__ == "__main__":
    unittest.main()
