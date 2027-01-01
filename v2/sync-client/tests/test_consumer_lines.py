import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scraper


class FakePage:
    def __init__(self, html):
        self.html = html

    def content(self):
        return self.html


class ConsumerLineTests(unittest.TestCase):
    def test_reads_kt_and_lg_consumer_rows(self):
        html = """
        <table><caption>소비자 정책 회선관리 (KT)</caption><tbody>
          <tr><td>*123456</td><td>K망_선불</td><td>010-****-1001</td><td>홍*동</td><td>2026-12-01</td><td>12,000원</td><td>월 15,000원 요금제</td><td>사용</td><td>정상</td><td>A</td><td>2026-12-01 10:00:00</td></tr>
        </tbody></table>
        <table><caption>소비자 정책 회선관리 (LG)</caption><tbody>
          <tr><td>*654321</td><td>L망_선불</td><td>010-****-2002</td><td>김*수</td><td>2026-12-02</td><td>9,000원</td><td>2027-01-31</td><td>월 11,000원 요금제</td><td>사용</td><td>잔액0원</td><td>A</td><td>2026-12-02 10:00:00</td></tr>
        </tbody></table>
        """
        with patch.object(scraper, "open_page"), patch.object(scraper, "save_json"):
            rows = scraper.scrape_consumer_lines(FakePage(html))
        self.assertEqual(len(rows["KT망"]), 1)
        self.assertEqual(len(rows["LG망"]), 1)
        self.assertEqual(rows["KT망"][0]["망"], "KT")
        self.assertEqual(rows["LG망"][0]["요금제"], "월 11,000원 요금제")
        self.assertEqual(rows["LG망"][0]["회선상태"], "사용")
        self.assertEqual(rows["LG망"][0]["내용"], "잔액0원")

    def test_missing_network_table_raises_instead_of_saving_empty_data(self):
        html = "<table><caption>소비자 정책 회선관리 (KT)</caption></table>"
        with patch.object(scraper, "open_page"), patch.object(scraper, "save_json") as save:
            with self.assertRaisesRegex(RuntimeError, "KT·LG 표"):
                scraper.scrape_consumer_lines(FakePage(html))
        save.assert_not_called()

    def test_screen_total_must_match_parsed_detail_rows(self):
        html = """
        <h2>소비자 정책 회선관리(KT)</h2><p>소비자 정책 회선 (총 2 건)</p>
        <table><tbody><tr><td>회원번호</td><td>구분</td><td>전화번호</td><td>이름</td><td>일자</td><td>잔액</td><td>요금제</td><td>상태</td><td>내용</td></tr>
        <tr><td>*123456</td><td>K망_선불</td><td>masked</td><td>홍*동</td><td>2026-12-01</td><td>0</td><td>선불</td><td>사용</td><td>정상</td></tr></tbody></table>
        <h2>소비자 정책 회선관리(LG)</h2><p>소비자 정책 회선 (총 1 건)</p>
        <table><tbody><tr><td>회원번호</td><td>구분</td><td>전화번호</td><td>이름</td><td>일자</td><td>잔액</td><td>유효기간</td><td>요금제</td><td>상태</td><td>내용</td></tr>
        <tr><td>*123456</td><td>L망_선불</td><td>masked</td><td>김*수</td><td>2026-12-02</td><td>0</td><td>2027-01-01</td><td>선불</td><td>사용</td><td>정상</td></tr></tbody></table>
        """
        with patch.object(scraper, "open_page"), patch.object(scraper, "save_json") as save:
            with self.assertRaisesRegex(RuntimeError, "KT 표 행 수"):
                scraper.scrape_consumer_lines(FakePage(html))
        save.assert_not_called()
if __name__ == "__main__":
    unittest.main()
