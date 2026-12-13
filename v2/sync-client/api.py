"""
NRC 관리 앱 연동 API 서버
NRC관리 앱(prepaid1215.github.io/nr-manage)에서 이 로컬 API를 호출해서
nrcom.com 데이터를 가져갈 수 있습니다.

실행: python api.py
주소: http://localhost:5050
"""

import json
import hmac
import html
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
import threading
import webbrowser
import urllib.error
import urllib.request
from urllib.parse import quote
from datetime import datetime
from pathlib import Path
if __name__ == "__main__" and "--apply-update" in sys.argv:
    from auto_update import helper_main
    position = sys.argv.index("--apply-update")
    sys.exit(helper_main(sys.argv[position + 1]) if position + 1 < len(sys.argv) else 2)

from auto_update import UpdateManager, take_instance_lock
from platform_paths import data_root, is_mac_install
from sync_version import APP_RELEASE
from work_guard import ACTIVITY

if (__name__ == "__main__" and (getattr(sys, "frozen", False) or is_mac_install())
        and "--playwright-install" not in sys.argv and not take_instance_lock()):
    sys.exit(0)

from flask import Flask, Response, jsonify, request, g
from flask_cors import CORS
if getattr(sys, "frozen", False):
    # One-file extraction directories change on every run. Keep managed browsers outside that directory.
    os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(
        Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "ms-playwright"
    )
import keyring
import scraper as scraper_module
import queue_worker
import naver_login
import naver_stats
import naver_exposure
from scraper import run_daily, run_sales_now, run_closings, run_combined, run_member_lookup
from queue_worker import configure_worker, configure_worker_from_session, worker_configuration, worker_loop

NAVER_KEYRING_SERVICE = "NRC-Management-Naver"

if getattr(sys, "frozen", False) and (sys.stdout is None or not hasattr(sys.stdout, "write")):
    # --windowed 빌드는 콘솔이 없어 sys.stdout/stderr가 None이라 print()가 죽는다.
    # 로그 파일로 대신 보내서 기존 print() 호출들이 계속 동작하게 한다.
    _log_dir = data_root()
    _log_dir.mkdir(parents=True, exist_ok=True)
    _log_file = open(_log_dir / "nrcsync.log", "a", encoding="utf-8", buffering=1)
    sys.stdout = _log_file
    sys.stderr = _log_file

app = Flask(__name__)
CORS(
    app,
    origins=["https://prepaid1215.github.io"],
    allow_headers=["Content-Type", "X-NRC-Sync-Token"],
    allow_private_network=True,
)
SYNC_TOKEN = os.getenv("NRC_SYNC_TOKEN", "")
STARTUP_TOKEN = ""
if "--updated-token" in sys.argv:
    _position = sys.argv.index("--updated-token")
    if _position + 1 < len(sys.argv) and re.fullmatch(r"[0-9a-f]{32}", sys.argv[_position + 1]):
        STARTUP_TOKEN = sys.argv[_position + 1]


@app.get("/health")
def health():
    return jsonify(ok=True, collectorVersion=scraper_module.COLLECTOR_VERSION,
                   release=APP_RELEASE, startupToken=STARTUP_TOKEN, update=update_manager.snapshot(),
                   **queue_worker.local_device_status())


@app.get("/update-status")
def update_status():
    state = update_manager.snapshot()
    checked = datetime.fromtimestamp(state["lastChecked"]).strftime("%Y-%m-%d %H:%M:%S") if state.get("lastChecked") else "실행 후 자동 확인 예정"
    return Response(f'''<!doctype html><meta charset="utf-8"><title>NRC Sync 업데이트</title>
    <main style="font-family:system-ui;max-width:560px;margin:48px auto;padding:24px">
    <h1>NRC Sync 자동 업데이트</h1><p>현재 버전: {html.escape(scraper_module.COLLECTOR_VERSION)}</p>
    <p>{html.escape(state.get('message') or '실행 후와 이후 30분마다 새 버전을 확인합니다.')}</p>
    <p>최근 확인: {html.escape(checked)}</p><p>수집·메모장 작업이 끝난 뒤 업데이트합니다. 업데이트 실패 시 이전 버전으로 복구합니다.</p>
    </main>''', content_type="text/html; charset=utf-8")


@app.before_request
def require_sync_token():
    if request.method == "OPTIONS" or not request.path.startswith("/api/"):
        return None
    supplied = request.headers.get("X-NRC-Sync-Token", "")
    if not SYNC_TOKEN or not hmac.compare_digest(supplied, SYNC_TOKEN):
        return jsonify({"ok": False, "message": "내 컴퓨터 연결 코드가 맞지 않습니다."}), 401


@app.before_request
def protect_active_request():
    if request.path not in ("/health", "/update-status") and request.method != "OPTIONS":
        g.update_activity = ACTIVITY.activity()
        g.update_activity.__enter__()


@app.teardown_request
def release_active_request(_error):
    context = g.pop("update_activity", None)
    if context is not None:
        context.__exit__(None, None, None)


def install_dir():
    return data_root()


# EXE 설치본과 맥 설치본은 업데이트 때 프로그램 폴더가 바뀌므로 자료를 설치 폴더의 data/에 둔다.
DATA_DIR = (
    install_dir() / "data" if getattr(sys, "frozen", False) or is_mac_install() else Path(__file__).parent / "data"
)
sync_state = {"running": False, "completed": False, "error": None, "message": "대기 중"}
if is_mac_install():
    from mac_update import MacSourceUpdater
    update_manager = MacSourceUpdater()
else:
    update_manager = UpdateManager()
SCHEDULES_FILE = DATA_DIR / "sync_schedules.json"
KEYRING_SERVICE = "NRC-Management-Scheduler"
MANUAL_KEYRING_SERVICE = "NRC-Management-Manual"
SUPABASE_URL = "https://ymagjzwebshfnjiisrao.supabase.co"
SUPABASE_KEY = "sb_publishable_odxxHbBufV-ZSFlVJ8xFiw_18hBVyJf"


def setup_page(message="", error=False):
    configured = worker_configuration()
    current_name = html.escape(str(configured.get("device_name", "")))
    current_nrc = html.escape(str(configured.get("source_account_id", "")))
    notice = ""
    if message:
        color = "#b42318" if error else "#176b4d"
        notice = f'<div style="padding:12px;border-radius:12px;background:#f5f3ff;color:{color};margin-bottom:16px">{html.escape(message)}</div>'
    return f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>NRC Sync PC 등록</title><style>
    body{{font-family:system-ui,sans-serif;background:#f6f5ff;margin:0;padding:24px;color:#202038}}
    main{{max-width:560px;margin:24px auto;background:white;padding:28px;border-radius:24px;box-shadow:0 18px 50px #5048a51f}}
    h1{{color:#5b55b9}}p{{color:#6e7191;line-height:1.55}}label{{display:block;margin:15px 0 6px}}
    input{{box-sizing:border-box;width:100%;padding:13px;border:1px solid #d8d8ea;border-radius:12px;font-size:16px}}
    button{{width:100%;margin-top:22px;padding:14px;border:0;border-radius:13px;background:#655cc8;color:white;font-weight:700;font-size:16px}}
    small{{display:block;margin-top:16px;color:#8386a3;line-height:1.5}}</style>
    <main><h1>NRC Sync PC 등록</h1><p>이 PC를 앱 계정에 한 번 등록하면 연결 코드 없이 어디서든 수집을 요청할 수 있습니다.</p>{notice}
    <form method="post" action="/setup/save">
    <label>이 PC 이름</label><input name="deviceName" value="{current_name}" placeholder="예: 사무실 PC" required>
    <label>관리 앱 아이디</label><input name="appUsername" autocomplete="username" required>
    <label>관리 앱 비밀번호</label><input name="appPassword" type="password" autocomplete="current-password" required>
    <label>NRC 홈페이지 아이디</label><input name="nrcLoginId" value="{current_nrc}" autocomplete="username" required>
    <label>NRC 홈페이지 비밀번호</label><input name="nrcPassword" type="password" autocomplete="current-password" required>
    <button type="submit">이 PC 등록하기</button></form>
    <small>NRC 비밀번호는 Supabase로 전송하지 않고 이 PC의 Windows 자격 증명 저장소에만 보관됩니다.</small></main></html>'''


@app.route("/setup", methods=["GET"])
def worker_setup_page():
    configured = worker_configuration()
    message = "이 PC가 이미 등록되어 있습니다. 다시 저장하면 계정 정보를 갱신합니다." if configured.get("configured") else ""
    return Response(setup_page(message), content_type="text/html; charset=utf-8")


@app.route("/setup/save", methods=["POST"])
def worker_setup_save():
    try:
        device = configure_worker(
            request.form.get("appUsername", ""),
            request.form.get("appPassword", ""),
            request.form.get("nrcLoginId", ""),
            request.form.get("nrcPassword", ""),
            request.form.get("deviceName", ""),
        )
        return Response(
            setup_page(f"{device['device_name']} 등록 완료. 이제 이 창을 닫아도 됩니다."),
            content_type="text/html; charset=utf-8",
        )
    except Exception as exc:
        return Response(setup_page(str(exc), True), status=400, content_type="text/html; charset=utf-8")


def notes_page(message="", error=False):
    configured = worker_configuration()
    notice = ""
    if message:
        color = "#b42318" if error else "#176b4d"
        notice = f'<div style="padding:12px;border-radius:12px;background:#f5f3ff;color:{color};margin-bottom:16px">{html.escape(message)}</div>'
    if not configured.get("configured"):
        notice = f'<div style="padding:12px;border-radius:12px;background:#fff4f2;color:#b42318;margin-bottom:16px">이 PC가 아직 앱 계정에 등록되지 않았습니다. 먼저 웹 앱에서 "이 PC 자동 등록"을 진행하세요.</div>' + notice
    return f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>오늘 제목 메모장</title><style>
    body{{font-family:system-ui,sans-serif;background:#f6f5ff;margin:0;padding:24px;color:#202038}}
    main{{max-width:560px;margin:24px auto;background:white;padding:28px;border-radius:24px;box-shadow:0 18px 50px #5048a51f}}
    h1{{color:#5b55b9}}p{{color:#6e7191;line-height:1.55}}
    textarea{{box-sizing:border-box;width:100%;min-height:220px;padding:13px;border:1px solid #d8d8ea;border-radius:12px;font-size:15px;line-height:1.6}}
    button{{width:100%;margin-top:16px;padding:14px;border:0;border-radius:13px;background:#655cc8;color:white;font-weight:700;font-size:16px}}
    small{{display:block;margin-top:16px;color:#8386a3;line-height:1.5}}</style>
    <main><h1>오늘 제목 메모장</h1><p>오늘 쓴 글 제목을 한 줄에 하나씩 붙여넣으면 번호를 지우고 정리해서 활동 기록에 저장합니다.</p>{notice}
    <form method="post" action="/notes/save">
    <textarea name="titles" placeholder="정지된 휴대폰 본인인증 방법&#10;편의점 유심으로 10분 만에 개통하기" autofocus></textarea>
    <button type="submit">오늘 기록에 저장</button></form>
    <small>이 컴퓨터에 등록된 앱 계정의 오늘({datetime.now().date().isoformat()}) 활동 기록에 저장됩니다.</small></main></html>'''


@app.route("/notes", methods=["GET"])
def notes_get():
    return Response(notes_page(), content_type="text/html; charset=utf-8")


def clean_titles(raw_text):
    lines = str(raw_text or "").replace("\r\n", "\n").split("\n")
    cleaned = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        line = re.sub(r"^\s*(?:[0-9]+[.)]|[-*•])\s*", "", line).strip()
        if line:
            cleaned.append(line)
    return cleaned


def load_today_titles():
    """이 PC에 등록된 계정의 오늘 postTitles를 읽어온다. 미등록이면 None."""
    device = queue_worker._load_device()
    if not device:
        return None
    today = datetime.now().date().isoformat()
    rows = queue_worker._rest(
        f"daily_activities?owner_id=eq.{device['owner_id']}&activity_date=eq.{today}&select=content"
    )
    content = (rows[0].get("content") or {}) if rows else {}
    return content.get("postTitles") or []


def save_today_titles(titles):
    """오늘 postTitles를 저장한다(다른 필드는 보존). 미등록 PC면 RuntimeError."""
    device = queue_worker._load_device()
    if not device:
        raise RuntimeError('이 PC가 아직 앱 계정에 등록되지 않았습니다. 먼저 웹 앱에서 "이 PC 자동 등록"을 진행하세요.')
    today = datetime.now().date().isoformat()
    existing_rows = queue_worker._rest(
        f"daily_activities?owner_id=eq.{device['owner_id']}&activity_date=eq.{today}&select=content"
    )
    existing_content = (existing_rows[0].get("content") or {}) if existing_rows else {}
    existing_content["postTitles"] = titles
    queue_worker._rest(
        "daily_activities?on_conflict=owner_id,activity_date",
        "POST",
        {
            "owner_id": device["owner_id"],
            "activity_date": today,
            "content": existing_content,
            "updated_at": queue_worker.utc_now(),
        },
        "resolution=merge-duplicates,return=minimal",
    )


@app.route("/notes/save", methods=["POST"])
def notes_save():
    titles = clean_titles(request.form.get("titles", ""))
    if not titles:
        return Response(notes_page("저장할 제목이 없습니다.", True), status=400, content_type="text/html; charset=utf-8")
    try:
        save_today_titles(titles)
    except Exception as exc:
        return Response(notes_page(f"저장 실패: {exc}", True), status=400, content_type="text/html; charset=utf-8")
    return Response(
        notes_page(f"제목 {len(titles)}개를 오늘 기록에 저장했습니다."),
        content_type="text/html; charset=utf-8",
    )


def open_sticky_note():
    """트레이에서 누르면 브라우저 대신 늘 위에 떠 있는 작은 메모장 창을 연다."""
    def _run():
        import tkinter as tk

        root = tk.Tk()
        root.title("오늘 제목 메모장")
        root.geometry("360x430")
        root.attributes("-topmost", True)
        root.configure(bg="#f7f7fb")

        tk.Label(
            root,
            text="오늘 쓴 글 제목을 한 줄에 하나씩 적으세요.",
            wraplength=330,
            justify="left",
            bg="#f7f7fb",
            fg="#6e7191",
            font=("맑은 고딕", 9),
        ).pack(padx=14, pady=(14, 6), anchor="w")

        text = tk.Text(root, wrap="word", font=("맑은 고딕", 11), relief="solid", borderwidth=1)
        text.pack(fill="both", expand=True, padx=14, pady=4)

        try:
            existing = load_today_titles()
            if existing:
                text.insert("1.0", "\n".join(existing))
        except Exception:
            pass

        status_var = tk.StringVar(value="")
        tk.Label(root, textvariable=status_var, bg="#f7f7fb", fg="#5b55b9", font=("맑은 고딕", 9)).pack(pady=(2, 2))

        def save():
            titles = clean_titles(text.get("1.0", "end"))
            if not titles:
                status_var.set("저장할 제목이 없습니다.")
                return
            try:
                save_today_titles(titles)
                status_var.set(f"{len(titles)}개 저장했습니다.")
                root.after(900, root.destroy)
            except Exception as exc:
                status_var.set(str(exc))

        tk.Button(
            root,
            text="오늘 기록에 저장",
            command=save,
            bg="#5b55b9",
            fg="white",
            activebackground="#6c63d1",
            activeforeground="white",
            relief="flat",
            font=("맑은 고딕", 10, "bold"),
            pady=9,
        ).pack(fill="x", padx=14, pady=(4, 14))

        root.mainloop()

    ACTIVITY.start_thread(_run)


def naver_credential(label):
    saved = keyring.get_password(NAVER_KEYRING_SERVICE, label)
    return json.loads(saved) if saved else {}


def naver_page(message="", error=False):
    accounts = naver_login.list_sessions()
    notice = ""
    if message:
        color = "#b42318" if error else "#176b4d"
        notice = f'<div style="padding:12px;border-radius:12px;background:#f5f3ff;color:{color};margin-bottom:16px">{html.escape(message)}</div>'
    rows = "".join(
        f'<li><div class="acct-row"><b>{html.escape(label)}</b>'
        f'<div class="acct-actions">'
        f'<a class="btn" href="/naver/stats/{quote(label)}/uv">방문자</a>'
        f'<a class="btn" href="/naver/stats/{quote(label)}/today">통계</a>'
        f'<a class="btn" href="/naver/exposure/{quote(label)}">노출</a>'
        f'<form method="post" action="/naver/delete" style="display:inline">'
        f'<input type="hidden" name="label" value="{html.escape(label)}">'
        f'<button class="btn danger" type="submit">삭제</button></form>'
        f'</div></div></li>'
        for label in accounts
    ) or '<li style="color:#8386a3">저장된 계정이 없습니다.</li>'
    return f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>네이버 계정 로그인</title><style>
    body{{font-family:system-ui,sans-serif;background:#f6f5ff;margin:0;padding:24px;color:#202038}}
    main{{max-width:560px;margin:24px auto;background:white;padding:28px;border-radius:24px;box-shadow:0 18px 50px #5048a51f}}
    h1{{color:#5b55b9}}h2{{font-size:16px;color:#5b55b9;margin-top:28px}}p{{color:#6e7191;line-height:1.55}}
    label{{display:block;margin:15px 0 6px}}
    input{{box-sizing:border-box;width:100%;padding:13px;border:1px solid #d8d8ea;border-radius:12px;font-size:16px}}
    button{{padding:10px 14px;border:0;border-radius:10px;background:#655cc8;color:white;font-weight:700;font-size:14px;cursor:pointer}}
    form#naverForm button{{width:100%;margin-top:22px;padding:14px;font-size:16px}}
    ul{{list-style:none;padding:0}}li{{padding:10px 0;border-bottom:1px solid #eee}}
    .acct-row{{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}}
    .acct-actions{{display:flex;gap:6px;flex-wrap:wrap}}
    .btn{{display:inline-block;padding:8px 12px;border-radius:8px;background:#f0efff;color:#5b55b9;font-size:13px;font-weight:700;text-decoration:none;border:0}}
    .btn.danger{{background:#fff0f0;color:#b42318}}
    small{{display:block;margin-top:16px;color:#8386a3;line-height:1.5}}</style>
    <main><h1>네이버 계정 로그인</h1><p>블로그 통계·글 목록을 자동 수집할 네이버 계정을 등록합니다. 저장 버튼을 누르면 이 PC에 로그인 창이 뜨고, 로그인에 성공하면 쿠키가 <b>이 PC에만</b> 저장됩니다(다른 PC나 클라우드로 전송되지 않음).</p>{notice}
    <form id="naverForm" method="post" action="/naver/accounts/save">
    <label>계정 별명(채널 구분용)</label><input name="label" placeholder="예: 프로필1" required>
    <label>네이버 블로그 주소(blogId)</label><input name="blogId" placeholder="예: donatele (blog.naver.com/뒤에 오는 부분)" required>
    <label>네이버 아이디</label><input name="naverId" autocomplete="off" required>
    <label>네이버 비밀번호</label><input name="password" type="password" autocomplete="new-password" required>
    <button type="submit">로그인 창 열고 쿠키 저장</button></form>
    <small>로그인 창에서 자동입력 방지문자(캡차)나 새 기기 확인이 뜨면 그 창에서 직접 완료하면 됩니다. 최대 3분까지 기다립니다.</small>
    <h2>저장된 계정</h2><ul>{rows}</ul>
    </main></html>'''


@app.route("/naver/accounts", methods=["GET"])
def naver_accounts_get():
    return Response(naver_page(), content_type="text/html; charset=utf-8")


@app.route("/naver/accounts/save", methods=["POST"])
def naver_accounts_save():
    label = request.form.get("label", "").strip()
    blog_id = request.form.get("blogId", "").strip()
    naver_id = request.form.get("naverId", "").strip()
    password = request.form.get("password", "")
    if not label or not blog_id or len(naver_id) < 2 or len(password) < 2:
        return Response(
            naver_page("계정 별명·블로그 주소·아이디·비밀번호를 확인하세요.", True),
            status=400,
            content_type="text/html; charset=utf-8",
        )
    try:
        naver_login.login_and_save_cookies(label, naver_id, password)
        keyring.set_password(
            NAVER_KEYRING_SERVICE, label,
            json.dumps({"naverId": naver_id, "password": password, "blogId": blog_id}),
        )
    except Exception as exc:
        return Response(naver_page(f"로그인 실패: {exc}", True), status=400, content_type="text/html; charset=utf-8")
    return Response(
        naver_page(f'"{label}" 계정 로그인 쿠키를 이 PC에 저장했습니다.'),
        content_type="text/html; charset=utf-8",
    )


def naver_result_page(title, back_label, body_html):
    return f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>{html.escape(title)}</title><style>
    body{{font-family:system-ui,sans-serif;background:#f6f5ff;margin:0;padding:24px;color:#202038}}
    main{{max-width:480px;margin:24px auto;background:white;padding:28px;border-radius:24px;box-shadow:0 18px 50px #5048a51f}}
    h1{{color:#5b55b9;font-size:18px}}
    .num{{font-size:40px;font-weight:800;color:#5b55b9;margin:18px 0}}
    table{{width:100%;border-collapse:collapse;margin-top:8px}}
    td{{padding:8px 0;border-bottom:1px solid #eee;font-size:14px}}
    td:last-child{{text-align:right;font-weight:700;color:#5b55b9}}
    a.back{{display:inline-block;margin-top:20px;color:#8386a3;text-decoration:none;font-size:13px}}
    .error{{color:#b42318}}
    input{{box-sizing:border-box;width:100%;padding:13px;border:1px solid #d8d8ea;border-radius:12px;font-size:16px;margin:10px 0}}
    button{{padding:12px 16px;border:0;border-radius:10px;background:#655cc8;color:white;font-weight:700;font-size:14px;width:100%}}
    </style><main><h1>{html.escape(title)}</h1>{body_html}
    <a class="back" href="/naver/accounts">&larr; {html.escape(back_label)}</a></main></html>'''


@app.route("/naver/stats/<label>/<kind>", methods=["GET"])
def naver_stats_view(label, kind):
    credential = naver_credential(label)
    blog_id = credential.get("blogId", "")
    if not blog_id:
        return Response(
            naver_result_page("통계", "계정 목록으로", '<p class="error">이 계정에 등록된 블로그 주소가 없습니다.</p>'),
            content_type="text/html; charset=utf-8",
        )
    try:
        if kind == "uv":
            data = naver_stats.fetch_visitors(label, blog_id)
            body = f'<p>{html.escape(label)} · 오늘 순방문자수</p><div class="num">{html.escape(str(data.get("순방문자수") or "확인 안 됨"))}명</div>'
        else:
            data = naver_stats.fetch_today(label, blog_id)
            rows = "".join(f"<tr><td>{html.escape(k)}</td><td>{html.escape(str(v) if v else '-')}</td></tr>" for k, v in data.items())
            body = f'<p>{html.escape(label)} · 오늘 현황</p><table>{rows}</table>'
    except Exception as exc:
        body = f'<p class="error">불러오지 못했습니다: {html.escape(str(exc))}</p>'
    return Response(naver_result_page("통계" if kind != "uv" else "방문자", "계정 목록으로", body), content_type="text/html; charset=utf-8")


@app.route("/naver/exposure/<label>", methods=["GET"])
def naver_exposure_form(label):
    body = '''<form method="post"><label>확인할 검색 키워드<input name="keyword" placeholder="예: 수원 선불폰" required></label>
    <button type="submit">노출 확인</button></form><p style="color:#8386a3;font-size:12px">모바일 검색에서 스크롤하며 실제로 확인하므로 1~2분 걸릴 수 있습니다.</p>'''
    return Response(naver_result_page(f"{label} · 노출 확인", "계정 목록으로", body), content_type="text/html; charset=utf-8")


@app.route("/naver/exposure/<label>", methods=["POST"])
def naver_exposure_run(label):
    credential = naver_credential(label)
    blog_id = credential.get("blogId", "")
    keyword = request.form.get("keyword", "").strip()
    if not blog_id or not keyword:
        return Response(naver_result_page("노출 확인", "계정 목록으로", '<p class="error">블로그 주소 또는 키워드가 없습니다.</p>'), content_type="text/html; charset=utf-8")
    try:
        result = naver_exposure.check_keyword(label, blog_id, keyword)
        rows = ""
        for stage_name, stage_key in (("통합검색", "integrated"), ("블로그탭", "blog_tab")):
            found = result.get(stage_key)
            value = f"{found['rank']}번째 (스크롤 {found['scroll']})" if found else "미노출"
            rows += f"<tr><td>{stage_name}</td><td>{html.escape(value)}</td></tr>"
        body = f'<p>"{html.escape(keyword)}" 검색 결과</p><table>{rows}</table>'
    except Exception as exc:
        body = f'<p class="error">확인 실패: {html.escape(str(exc))}</p>'
    return Response(naver_result_page(f"{label} · 노출 확인", "계정 목록으로", body), content_type="text/html; charset=utf-8")


@app.route("/naver/delete", methods=["POST"])
def naver_accounts_delete():
    label = request.form.get("label", "").strip()
    if label:
        naver_login.delete_session(label)
        try:
            keyring.delete_password(NAVER_KEYRING_SERVICE, label)
        except keyring.errors.PasswordDeleteError:
            pass
    return Response(naver_page(f'"{label}" 계정을 삭제했습니다.'), content_type="text/html; charset=utf-8")


@app.route("/register-device-auto", methods=["POST", "OPTIONS"])
def register_device_auto():
    """웹 앱에 이미 로그인된 세션을 그대로 받아 입력창 없이 이 PC를 등록한다."""
    if request.method == "OPTIONS":
        return "", 204
    body = request.get_json(silent=True) or {}
    try:
        device = configure_worker_from_session(
            body.get("accessToken", ""),
            body.get("refreshToken", ""),
            body.get("deviceName") or None,
            body.get("expiresIn"),
        )
        install_persistently()
        return jsonify({"ok": True, "device": device})
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 400


def load_schedules():
    if not SCHEDULES_FILE.exists():
        return []
    with open(SCHEDULES_FILE, encoding="utf-8") as handle:
        return json.load(handle)


def save_schedules(items):
    with open(SCHEDULES_FILE, "w", encoding="utf-8") as handle:
        json.dump(items, handle, ensure_ascii=False, indent=2)


def http_json(url, body, headers):
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.loads(response.read().decode("utf-8") or "{}")


def upload_snapshot(user_id, source_account_id, refresh_token):
    auth = http_json(
        f"{SUPABASE_URL}/auth/v1/token?grant_type=refresh_token",
        {"refresh_token": refresh_token},
        {"apikey": SUPABASE_KEY, "Content-Type": "application/json"},
    )
    data = load_json("combined_latest.json")
    if not data:
        raise RuntimeError("업로드할 JSON이 없습니다.")
    http_json(
        f"{SUPABASE_URL}/rest/v1/nrc_sync_snapshots",
        {"owner_id": user_id, "source_account_id": source_account_id, "snapshot_type": "combined", "payload": data},
        {"apikey": SUPABASE_KEY, "Authorization": f"Bearer {auth['access_token']}", "Content-Type": "application/json", "Prefer": "return=minimal"},
    )
    return auth.get("refresh_token", refresh_token)
def load_json(filename):
    path = DATA_DIR / filename
    if path.exists():
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return None


# ─────────────────────────────────────────
# 1. 소비자 회선현황 (매일 자동 수집된 데이터)
# ─────────────────────────────────────────
@app.route("/api/consumers", methods=["GET"])
def get_consumers():
    data = load_json("consumer_lines.json")
    if data:
        return jsonify({"ok": True, "data": data})
    return jsonify({"ok": False, "message": "데이터 없음. 먼저 /api/sync/daily 를 호출하세요."}), 404


# ─────────────────────────────────────────
# 2. 본인매출내역 (즉시 수집)
# ─────────────────────────────────────────
@app.route("/api/sales", methods=["GET"])
def get_sales():
    """
    저장된 최신 매출 데이터 반환
    ?refresh=1 이면 즉시 nrcom에서 다시 수집
    """
    if request.args.get("refresh") == "1":
        period = request.args.get("period", "당월")
        def _run():
            run_sales_now(period)
        thread = ACTIVITY.start_thread(_run)
        thread.join(timeout=60)

    data = load_json("sales_latest.json")
    if data:
        return jsonify({"ok": True, "data": data})
    return jsonify({"ok": False, "message": "데이터 없음. ?refresh=1 파라미터로 수집하세요."}), 404


# ─────────────────────────────────────────
# 3. 메인 실적 요약
# ─────────────────────────────────────────
@app.route("/api/stats", methods=["GET"])
def get_stats():
    data = load_json("main_stats.json")
    if data:
        return jsonify({"ok": True, "data": data})
    return jsonify({"ok": False, "message": "데이터 없음"}), 404


@app.route("/api/closings", methods=["GET"])
def get_closings():
    """월별 1~4차 마감 실적. ?year=2026&month=8&refresh=1"""
    now = datetime.now()
    year = request.args.get("year", now.year, type=int)
    month = request.args.get("month", now.month, type=int)
    filename = f"closings_{year:04d}_{month:02d}.json"
    if request.args.get("refresh") == "1":
        run_closings(year, month)
    data = load_json(filename)
    if data:
        return jsonify({"ok": True, "data": data})
    return jsonify({"ok": False, "message": "해당 월 마감 데이터 없음"}), 404


# ─────────────────────────────────────────
# 4. 수동 동기화 트리거
# ─────────────────────────────────────────
@app.route("/api/sync/daily", methods=["POST"])
def sync_daily():
    """소비자현황 + 실적요약 즉시 수집"""
    def _run():
        run_daily()
    ACTIVITY.start_thread(_run)
    return jsonify({"ok": True, "message": "백그라운드에서 수집 시작됨. /api/consumers 로 결과 확인 가능."})


@app.route("/api/sync/sales", methods=["POST"])
def sync_sales():
    """매출내역 즉시 수집"""
    period = request.json.get("period", "당월") if request.json else "당월"
    def _run():
        run_sales_now(period)
    ACTIVITY.start_thread(_run)
    return jsonify({"ok": True, "message": f"매출내역({period}) 수집 시작. /api/sales 로 결과 확인."})


@app.route("/api/sync/closings", methods=["POST"])
def sync_closings():
    body = request.json or {}
    now = datetime.now()
    year = int(body.get("year", now.year))
    month = int(body.get("month", now.month))
    ACTIVITY.start_thread(run_closings, args=(year, month))
    return jsonify({"ok": True, "message": f"{year}년 {month}월 마감차수 수집 시작"})


def start_combined_collection(body):
    """계보·NV·소비자회선 수집을 시작"""
    if sync_state["running"]:
        return True, "이미 수집 중입니다."

    app_user_id = str(body.get("appUserId", ""))
    login_id = str(body.get("loginId", "")).strip()
    password = str(body.get("password", ""))
    saved_text = keyring.get_password(MANUAL_KEYRING_SERVICE, app_user_id) if app_user_id else None
    if (not login_id or not password) and saved_text:
        saved = json.loads(saved_text)
        login_id = login_id or saved.get("loginId", "")
        password = password or saved.get("password", "")
    if len(login_id) < 3 or len(password) < 4:
        return False, "NRC 홈페이지 아이디와 비밀번호를 확인하세요."
    if body.get("remember") and app_user_id:
        keyring.set_password(MANUAL_KEYRING_SERVICE, app_user_id, json.dumps({"loginId": login_id, "password": password}))

    def _run():
        sync_state.update(running=True, completed=False, error=None, message="NRC 로그인 및 계보·NV·소비자회선 수집 중...")
        try:
            scraper_module.USER_ID = login_id
            scraper_module.USER_PW = password
            run_combined()
            sync_state.update(running=False, completed=True, message="계보·NV·소비자회선 수집 완료", source_account_id=login_id)
        except Exception as exc:
            sync_state.update(running=False, completed=False, error=str(exc), message="수집 실패")

    ACTIVITY.start_thread(_run)
    return True, "계보·NV·소비자회선 수집을 시작했습니다."


@app.route("/api/sync/combined", methods=["POST"])
def sync_combined():
    ok, message = start_combined_collection(request.json or {})
    return jsonify({"ok": ok, "message": message}), 200 if ok else 400


def fetch_approved_credentials(access_token):
    """웹 앱 로그인 토큰으로 서버에서 '공유 PC 수집 승인'된 본인의 NRC 계정 정보를 받는다.

    수집이 쓰는 것과 같은 계정이다. 서버가 토큰을 확인하고 본인 계정만 돌려준다.
    토큰이 무효하면 PermissionError.
    """
    if len(access_token or "") < 20:
        raise PermissionError("앱 로그인 정보가 없습니다.")
    try:
        data = queue_worker._json_request(
            f"{queue_worker.CLOUD_COORDINATOR}/credentials/reveal",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=90,  # 무료 서버가 잠들어 있으면 깨어나는 데 1분 가까이 걸린다.
        )
    except RuntimeError as exc:
        if "(401)" in str(exc):
            raise PermissionError(str(exc)) from exc
        raise
    return [row for row in ((data or {}).get("credentials") or []) if row.get("loginId") and row.get("password")]


@app.route("/lookup/member", methods=["POST", "OPTIONS"])
def lookup_member():
    """이름으로 내 산하 회원(10단계 밖 포함)을 NRC에서 찾아 매출 데이터를 돌려준다. 저장하지 않는다.

    /register-device-auto처럼 웹 앱에 로그인된 Supabase 토큰으로 호출자를 확인한다.
    (/api/* 경로가 쓰는 연결 코드는 지금 배포에 설정돼 있지 않다.)
    NRC 계정은 매출 수집과 같이 서버에 '공유 PC 수집 승인'된 계정을 PC가 서버에서 직접 받아 쓴다.
    비밀번호는 웹 페이지나 요청 본문을 거치지 않는다.
    """
    if request.method == "OPTIONS":
        return "", 204
    body = request.get_json(silent=True) or {}
    name = str(body.get("name", "")).strip()
    if not name or len(name) > 30:
        return jsonify({"ok": False, "message": "찾을 이름을 1~30자로 입력하세요."}), 400
    try:
        accounts = fetch_approved_credentials(str(body.get("accessToken", "")))
    except PermissionError:
        return jsonify({"ok": False, "message": "앱 로그인 확인에 실패했습니다. 다시 로그인한 뒤 시도하세요."}), 401
    except Exception as exc:
        print(f"승인 계정 확인 오류: {exc}")
        return jsonify({"ok": False, "message": f"서버에서 승인된 NRC 계정을 확인하지 못했습니다: {exc}"}), 502
    if not accounts:
        return jsonify({"ok": False, "code": "NO_CREDENTIALS",
                        "message": "공유 PC 수집 승인에 등록된 NRC 계정이 없습니다. 설정 > 수집에서 승인한 뒤 다시 시도하세요."}), 400
    wanted = str(body.get("sourceAccountId", "")).strip()
    if wanted:
        chosen = next((row for row in accounts if row.get("sourceAccountId") == wanted or row.get("loginId") == wanted), None)
        if not chosen:
            return jsonify({"ok": False, "code": "ACCOUNT_NOT_APPROVED",
                            "message": f"NRC 계정 {wanted}은(는) 공유 PC 수집 승인 목록에 없습니다."}), 400
    else:
        chosen = accounts[0]
    try:
        result = run_member_lookup(name, str(chosen["loginId"]), str(chosen["password"]),
                                   str(body.get("payDate", "")).strip() or None)
    except ValueError as exc:
        return jsonify({"ok": False, "message": str(exc)}), 400
    except Exception as exc:
        print(f"회원 검색 오류: {exc}")
        return jsonify({"ok": False, "message": f"NRC에서 회원을 찾지 못했습니다: {exc}"}), 500
    return jsonify({"ok": True, "sourceAccountId": chosen.get("sourceAccountId") or chosen["loginId"], **result})


@app.route("/collect/start", methods=["POST"])
def collect_start_form():
    """브라우저 CORS를 거치지 않는 로컬 전용 수집 시작 폼"""
    origin = request.headers.get("Origin", "")
    supplied = request.form.get("syncToken", "")
    allowed_origins = {"", "null", "https://prepaid1215.github.io"}
    if origin not in allowed_origins or not SYNC_TOKEN or not hmac.compare_digest(supplied, SYNC_TOKEN):
        return Response("연결 코드가 맞지 않습니다.", status=401, content_type="text/plain; charset=utf-8")
    ok, message = start_combined_collection(request.form)
    color = "#173b8f" if ok else "#c43d3d"
    html = f'''<!doctype html><meta charset="utf-8"><title>NRC Sync</title>
    <body style="font-family:sans-serif;padding:28px;color:{color}"><b>{message}</b>
    <script>setTimeout(() => window.close(), 700);</script></body>'''
    return Response(html, status=200 if ok else 400, content_type="text/html; charset=utf-8")


@app.route("/api/manual-credentials", methods=["GET", "DELETE"])
def manual_credentials():
    body = request.json or {} if request.method == "DELETE" else {}
    app_user_id = str(request.args.get("appUserId", "") if request.method == "GET" else body.get("appUserId", ""))
    if not app_user_id:
        return jsonify({"ok": False, "message": "앱 사용자 정보가 필요합니다."}), 400
    if request.method == "DELETE":
        try:
            keyring.delete_password(MANUAL_KEYRING_SERVICE, app_user_id)
        except keyring.errors.PasswordDeleteError:
            pass
        return jsonify({"ok": True})
    saved_text = keyring.get_password(MANUAL_KEYRING_SERVICE, app_user_id)
    if not saved_text:
        return jsonify({"ok": True, "saved": False})
    saved = json.loads(saved_text)
    return jsonify({"ok": True, "saved": True, "loginId": saved.get("loginId", "")})


def run_scheduled_collection(schedule_item):
    schedule_id = schedule_item["id"]
    secret_text = keyring.get_password(KEYRING_SERVICE, schedule_id)
    if not secret_text:
        raise RuntimeError("예약 계정의 자격 증명을 찾을 수 없습니다.")
    secret = json.loads(secret_text)
    sync_state.update(running=True, completed=False, error=None, message=f'{schedule_item["label"]} 예약 수집 중...')
    try:
        scraper_module.USER_ID = secret["loginId"]
        scraper_module.USER_PW = secret["password"]
        run_combined()
        rotated_token = upload_snapshot(secret["userId"], secret["loginId"], secret["refreshToken"])
        secret["refreshToken"] = rotated_token
        keyring.set_password(KEYRING_SERVICE, schedule_id, json.dumps(secret))
        status, error = "SUCCESS", None
        sync_state.update(running=False, completed=True, error=None, message=f'{schedule_item["label"]} 자동수집 및 업로드 완료', source_account_id=secret["loginId"])
    except Exception as exc:
        status, error = "ERROR", str(exc)
        sync_state.update(running=False, completed=False, error=error, message=f'{schedule_item["label"]} 자동수집 실패')
    items = load_schedules()
    for item in items:
        if item["id"] == schedule_id:
            item.update(last_run=datetime.now().isoformat(timespec="seconds"), last_status=status, last_error=error)
    save_schedules(items)


def scheduler_loop():
    while True:
        try:
            if not sync_state["running"]:
                now = datetime.now()
                today, current_time = now.date().isoformat(), now.strftime("%H:%M")
                for item in load_schedules():
                    last_day = str(item.get("last_run") or "")[:10]
                    if item.get("enabled", True) and last_day != today and current_time >= item["time"]:
                        ACTIVITY.start_thread(run_scheduled_collection, args=(item,))
                        break
        except Exception as exc:
            print(f"스케줄 확인 오류: {exc}")
        time.sleep(30)


@app.route("/api/schedules", methods=["GET", "POST", "DELETE"])
def schedules():
    items = load_schedules()
    if request.method == "GET":
        return jsonify({"ok": True, "schedules": items})
    body = request.json or {}
    if request.method == "DELETE":
        schedule_id = str(body.get("scheduleId", ""))
        try:
            keyring.delete_password(KEYRING_SERVICE, schedule_id)
        except keyring.errors.PasswordDeleteError:
            pass
        save_schedules([item for item in items if item["id"] != schedule_id])
        return jsonify({"ok": True})
    label = str(body.get("label", "")).strip()
    login_id = str(body.get("loginId", "")).strip()
    password = str(body.get("password", ""))
    run_time = str(body.get("time", ""))
    user_id = str(body.get("userId", ""))
    refresh_token = str(body.get("refreshToken", ""))
    if len(label) < 2 or len(login_id) < 3 or len(password) < 4 or len(run_time) != 5 or not user_id or not refresh_token:
        return jsonify({"ok": False, "message": "예약 이름, NRC 계정, 시간 정보를 확인하세요."}), 400
    schedule_id = uuid.uuid4().hex
    masked = "****" if len(login_id) <= 4 else f"{login_id[:2]}***{login_id[-2:]}"
    keyring.set_password(KEYRING_SERVICE, schedule_id, json.dumps({"loginId": login_id, "password": password, "userId": user_id, "refreshToken": refresh_token}))
    item = {"id": schedule_id, "label": label, "login_id_masked": masked, "time": run_time, "enabled": True, "last_run": None, "last_status": "WAITING", "last_error": None}
    items.append(item)
    save_schedules(items)
    return jsonify({"ok": True, "schedule": item})


@app.route("/api/combined", methods=["GET"])
def get_combined():
    data = load_json("combined_latest.json")
    if not data:
        return jsonify({"ok": False, "message": "수집된 10단계 데이터가 없습니다."}), 404
    collected_at = data.get("수집일시") or data.get("collectedAt")
    return jsonify({"ok": True, "data": data, "collected_at": collected_at})


# ─────────────────────────────────────────
# 5. 상태 확인
# ─────────────────────────────────────────
@app.route("/api/status", methods=["GET"])
def status():
    files = {}
    for name in ["consumer_lines.json", "sales_latest.json", "main_stats.json", "closings_latest.json"]:
        path = DATA_DIR / name
        if path.exists():
            data = load_json(name)
            files[name] = data.get("수집일시") if data else "파일 손상"
        else:
            files[name] = "없음"

    return jsonify({
        "ok": True,
        "server": "NRC Sync API",
        "version": "schedule-v1",
        "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "data_files": files,
        "sync": sync_state
    })


def startup_vbs_path():
    appdata = os.environ.get("APPDATA")
    if not appdata:
        return None
    return (
        Path(appdata)
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs"
        / "Startup"
        / "NRCSync.vbs"
    )


def ensure_startup_registered(target_exe):
    """Windows 로그인 시 자동 실행되도록 등록되어 있는지 매번 확인하고,
    빠져 있으면(사람이 지웠거나, 예전 버전이 등록을 안 했거나) 다시 만든다.
    이미 올바르게 등록돼 있으면 아무 것도 다시 쓰지 않는다."""
    startup_path = startup_vbs_path()
    if not startup_path:
        return
    # VBScript는 문자열 안의 큰따옴표를 ""(두 번)로 이스케이프한다.
    # \" 같은 백슬래시 이스케이프는 VBScript에 없어서 구문 오류가 난다.
    expected = (
        'Set shell = CreateObject("WScript.Shell")\r\n'
        f'shell.Run """{target_exe}""", 0, False\r\n'
    )
    try:
        if startup_path.exists() and startup_path.read_text(encoding="utf-8") == expected:
            return
        startup_path.parent.mkdir(parents=True, exist_ok=True)
        startup_path.write_text(expected, encoding="utf-8")
        print("✅ Windows 로그인 시 자동 실행되도록 등록했습니다.")
    except Exception as exc:
        print(f"⚠️ 자동 실행 등록 실패(수동 실행은 계속 가능): {exc}")


def ensure_startup_if_installed():
    """이미 설치 위치(%LOCALAPPDATA%\\NRCSync)에서 실행 중이면 시작프로그램
    등록이 살아있는지 확인한다. 설치 안 된 곳(다운로드 폴더 등)에서 그냥 실행
    중이면 아무 것도 하지 않는다 — 설치는 이제 웹 앱의 '이 PC 자동 등록'을
    눌렀을 때만 일어난다(install_persistently)."""
    if not getattr(sys, "frozen", False):
        return
    current_exe = Path(sys.executable).resolve()
    target_exe = install_dir() / "NRCSync.exe"
    if target_exe.exists() and current_exe == target_exe.resolve():
        ensure_startup_registered(target_exe)


def install_persistently():
    """'이 PC 자동 등록'을 누르면 호출된다. 실행파일을 설치 위치로 복사하고
    Windows 로그인 시 자동 실행되도록 등록한다. 지금 떠 있는 프로그램은 그대로
    두고(재시작 없음), 다음 실행부터 설치된 위치에서 자동으로 켜진다."""
    if not getattr(sys, "frozen", False):
        return
    current_exe = Path(sys.executable).resolve()
    target_exe = install_dir() / "NRCSync.exe"
    target_exe.parent.mkdir(parents=True, exist_ok=True)
    if current_exe != target_exe.resolve():
        try:
            shutil.copy2(current_exe, target_exe)
        except shutil.SameFileError:
            pass
    ensure_startup_registered(target_exe)

    update_manager.wake()


def ensure_chromium_installed():
    """처음 실행될 때 Playwright 브라우저를 한 번 자동 설치한다."""
    marker = DATA_DIR / ".chromium_installed"
    from playwright.sync_api import sync_playwright
    with sync_playwright() as playwright:
        browser_installed = Path(playwright.chromium.executable_path).is_file()
    if marker.exists() and browser_installed:
        return
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print("🧩 처음 실행 중입니다. NRC 수집용 브라우저를 설치합니다 (1~2분 소요)...")
    try:
        python_exe = sys.executable
        args = (
            [python_exe, "-m", "playwright", "install", "chromium"]
            if not getattr(sys, "frozen", False)
            else [python_exe, "--playwright-install"]
        )
        subprocess.run(args, check=True)
        marker.write_text("ok", encoding="utf-8")
        print("✅ 브라우저 설치 완료.")
    except Exception as exc:
        print(f"⚠️ 브라우저 자동 설치 실패, 수동으로 설치가 필요할 수 있습니다: {exc}")


APP_URL = "https://prepaid1215.github.io/nr-manage/v2/frontend/"


APP_URL = "https://prepaid1215.github.io/nr-manage/v2/frontend/"


def open_setup_page_if_needed():
    def _open():
        # Windows 로그인 직후에는 자격 증명 저장소(DPAPI)가 아직 준비되지 않아
        # keyring 조회가 일시적으로 실패할 수 있다. 즉시 판단하지 않고
        # 여유를 두고 여러 번 재확인한 뒤에도 미등록이면 그때 웹 앱을 열어
        # '이 PC 자동 등록'으로 이어지게 한다.
        for attempt in range(4):
            time.sleep(2 if attempt == 0 else 3)
            if worker_configuration().get("configured"):
                return
        try:
            webbrowser.open(APP_URL)
        except Exception:
            pass

    threading.Thread(target=_open, daemon=True).start()


def _tray_icon_image():
    from PIL import Image

    candidates = []
    if getattr(sys, "frozen", False):
        candidates.append(Path(sys._MEIPASS) / "app_icon.ico")
    candidates.append(Path(__file__).parent / "app_icon.ico")
    for candidate in candidates:
        if candidate.exists():
            return Image.open(candidate)
    image = Image.new("RGB", (64, 64), "#173b8f")
    return image


def run_with_tray():
    """트레이 아이콘이 되면 트레이로, 안 되면(라이브러리 없음 등) 콘솔 모드로 그냥 서버만 켠다.
    맥은 launchd가 백그라운드로 실행하므로 트레이 없이 서버만 켠다(메뉴는 웹 앱·http://127.0.0.1:5050 화면으로)."""
    if sys.platform == "darwin":
        app.run(host="127.0.0.1", port=5050, debug=False, use_reloader=False)
        return
    try:
        import pystray
    except Exception:
        app.run(host="127.0.0.1", port=5050, debug=False, use_reloader=False)
        return

    server_thread = threading.Thread(
        target=lambda: app.run(
            host="127.0.0.1", port=5050, debug=False, use_reloader=False
        ),
        daemon=True,
    )
    server_thread.start()

    def open_setup(icon_obj=None, item=None):
        webbrowser.open(APP_URL)

    def open_notes(icon_obj=None, item=None):
        open_sticky_note()

    def open_naver(icon_obj=None, item=None):
        webbrowser.open("http://127.0.0.1:5050/naver/accounts")

    def check_update(icon_obj=None, item=None):
        update_manager.wake()
        webbrowser.open("http://127.0.0.1:5050/update-status")

    def quit_app(icon_obj=None, item=None):
        icon_obj.stop()
        os._exit(0)

    menu = pystray.Menu(
        pystray.MenuItem("앱 열기", open_setup, default=True),
        pystray.MenuItem("오늘 제목 메모장", open_notes),
        pystray.MenuItem("네이버 계정 로그인", open_naver),
        pystray.MenuItem("업데이트 확인", check_update),
        pystray.MenuItem("종료", quit_app),
    )
    icon = pystray.Icon("NRCSync", _tray_icon_image(), "NRC Sync 실행 중", menu)
    icon.run()


if __name__ == "__main__":
    if "--playwright-install" in sys.argv:
        from playwright.__main__ import main as playwright_main

        sys.argv = ["playwright", "install", "chromium"]
        playwright_main()
        sys.exit(0)

    ensure_startup_if_installed()

    print("🚀 NRC Sync API 서버 시작")
    print("📡 주소: http://localhost:5050")
    print()
    print("사용 가능한 엔드포인트:")
    print("  GET  /api/status          - 서버 상태 및 데이터 최신 수집일시")
    print("  GET  /api/consumers       - 소비자 회선현황")
    print("  GET  /api/sales           - 최신 매출내역")
    print("  GET  /api/sales?refresh=1 - 매출내역 즉시 수집 후 반환")
    print("  GET  /api/stats           - 메인 실적 요약")
    print("  POST /api/sync/daily      - 소비자현황+실적 즉시 수집")
    print("  POST /api/sync/sales      - 매출내역 즉시 수집")
    print("  GET  /notes               - 오늘 제목 메모장")
    print("  GET  /naver/accounts      - 네이버 계정 로그인 쿠키 저장")
    print()
    ensure_chromium_installed()
    open_setup_page_if_needed()
    threading.Thread(target=scheduler_loop, daemon=True).start()
    threading.Thread(target=worker_loop, daemon=True).start()
    update_manager.start(initial_delay=180 if STARTUP_TOKEN else 15)
    run_with_tray()
