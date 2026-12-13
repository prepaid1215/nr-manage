import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scraper


def fake_launcher():
    pw = mock.Mock()
    browser = pw.chromium.launch.return_value
    browser.new_page.side_effect = lambda: mock.Mock(name="page")
    return pw


class NrcSessionTests(unittest.TestCase):
    def make(self):
        login = mock.Mock()
        return scraper.NrcSession(launcher=fake_launcher, login_fn=login), login

    def test_consecutive_jobs_log_in_once(self):
        session, login = self.make()
        pages = [session.run("acct1", "pw", lambda page: page) for _ in range(3)]
        self.assertEqual(login.call_count, 1)
        self.assertIs(pages[0], pages[2])

    def test_other_account_logs_in_again(self):
        session, login = self.make()
        session.run("acct1", "pw", lambda page: 1)
        session.run("acct2", "pw", lambda page: 2)
        self.assertEqual(login.call_count, 2)
        self.assertEqual(session.login_id, "acct2")

    def test_idle_session_is_reopened(self):
        session, login = self.make()
        session.run("acct1", "pw", lambda page: 1)
        session.last_used -= scraper.NrcSession.IDLE_SECONDS + 1
        self.assertFalse(session.warm)
        session.run("acct1", "pw", lambda page: 1)
        self.assertEqual(login.call_count, 2)

    def test_failure_on_reused_page_retries_once_with_fresh_login(self):
        session, login = self.make()
        session.run("acct1", "pw", lambda page: 1)
        calls = []

        def work(page):
            calls.append(page)
            if len(calls) == 1:
                raise RuntimeError("세션 만료")
            return "ok"

        self.assertEqual(session.run("acct1", "pw", work), "ok")
        self.assertEqual(login.call_count, 2)
        self.assertIsNot(calls[0], calls[1])

    def test_value_error_is_not_retried_and_keeps_session(self):
        session, login = self.make()
        session.run("acct1", "pw", lambda page: 1)
        with self.assertRaises(ValueError):
            session.run("acct1", "pw", mock.Mock(side_effect=ValueError("못 찾음")))
        self.assertEqual(login.call_count, 1)
        self.assertTrue(session.warm)

    def test_failure_on_fresh_login_closes_and_raises(self):
        session, login = self.make()
        with self.assertRaises(RuntimeError):
            session.run("acct1", "pw", mock.Mock(side_effect=RuntimeError("x")))
        self.assertFalse(session.warm)

    def test_close_if_idle(self):
        session, _ = self.make()
        session.run("acct1", "pw", lambda page: 1)
        session.close_if_idle()
        self.assertTrue(session.warm)
        session.last_used = 0
        session.close_if_idle()
        self.assertIsNone(session.login_id)


if __name__ == "__main__":
    unittest.main()
