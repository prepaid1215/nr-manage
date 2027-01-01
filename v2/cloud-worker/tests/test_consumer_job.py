import json
import tempfile
import unittest
from pathlib import Path

root = Path(__file__).resolve().parents[2]
import sys
sys.path.insert(0, str(root / "cloud-worker"))
from consumer_job import attach_consumer_lines


class ConsumerJobTests(unittest.TestCase):
    def test_attaches_matching_details(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, "consumer_lines.json").write_text(
                json.dumps({"KT망": [{"회선상태": "사용"}], "LG망": []}), encoding="utf-8"
            )
            data = {"consumerLinesAvailable": True, "consumerSummary": {"KT망": 1, "LG망": 0}}
            result = attach_consumer_lines(data, directory)
        self.assertEqual(len(result["consumerLines"]["KT망"]), 1)

    def test_missing_and_mismatched_details_fail_the_job(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(RuntimeError, "완료되지 않아"):
                attach_consumer_lines({"consumerLinesAvailable": False}, directory)
            Path(directory, "consumer_lines.json").write_text(
                json.dumps({"KT망": [], "LG망": []}), encoding="utf-8"
            )
            with self.assertRaisesRegex(RuntimeError, "건수가 달라"):
                attach_consumer_lines(
                    {"consumerLinesAvailable": True, "consumerSummary": {"KT망": 11, "LG망": 5}}, directory
                )


if __name__ == "__main__":
    unittest.main()
