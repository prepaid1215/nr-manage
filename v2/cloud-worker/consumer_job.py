"""Validation for NRC consumer-line detail handoff into the database snapshot."""

import json
from pathlib import Path


def attach_consumer_lines(data, data_dir):
    """Require detail rows to agree with summary counts before a cloud job succeeds."""
    if data.get("consumerLinesAvailable") is not True:
        raise RuntimeError("소비자 회선 상세 수집이 완료되지 않아 저장을 중단했습니다.")
    lines_path = Path(data_dir) / "consumer_lines.json"
    if not lines_path.is_file():
        raise RuntimeError("소비자 회선 상세 파일이 없어 저장을 중단했습니다.")
    lines = json.loads(lines_path.read_text(encoding="utf-8"))
    if not isinstance(lines, dict) or not isinstance(lines.get("KT망"), list) or not isinstance(lines.get("LG망"), list):
        raise RuntimeError("소비자 회선 KT·LG 상세 목록 형식이 올바르지 않습니다.")
    summary = data.get("consumerSummary") or {}
    counts = (summary.get("KT망"), summary.get("LG망"))
    actual = (len(lines["KT망"]), len(lines["LG망"]))
    if any(value is None for value in counts) or tuple(int(value) for value in counts) != actual:
        raise RuntimeError("소비자 회선 요약 건수와 상세 목록 건수가 달라 저장을 중단했습니다.")
    data["consumerLines"] = lines
    return data
