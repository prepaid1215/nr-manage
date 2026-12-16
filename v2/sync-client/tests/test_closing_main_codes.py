import unittest

import scraper


def row(code, name):
    return {"userId": str(code), "userName": name}


class ClosingMainCodesTest(unittest.TestCase):
    def test_main_needs_same_name_plus_one_and_two(self):
        genealogy = [row(884741, "임영은"), row(884742, "임영은"), row(884743, "임영은"),
                     row(887253, "임상재"), row(887254, "임상재"), row(887255, "임상재"),
                     row(920558, "이효주"), row(919764, "김계연"), row(890099, "한수진"), row(890100, "한수진")]
        self.assertEqual(scraper.closing_main_codes(genealogy), ["884741", "887253"])

    def test_tracked_members_outside_the_tree_count(self):
        genealogy = [row(884741, "임영은"), row(884742, "임영은"), row(884743, "임영은")]
        tracked = [row(900001, "홍길동"), row(900002, "홍길동"), row(900003, "홍길동"), row(884741, "임영은")]
        self.assertEqual(scraper.closing_main_codes(genealogy, tracked), ["884741", "900001"])

    def test_subcodes_are_not_mains(self):
        rows = [row(1, "가"), row(2, "가"), row(3, "가"), row(4, "가"), row(5, "가")]
        self.assertEqual(scraper.closing_main_codes(rows), ["1"])


if __name__ == "__main__":
    unittest.main()
