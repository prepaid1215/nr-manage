"""NRC 중앙 클라우드 Playwright 수집 서비스."""

import json
import base64
import hashlib
import hmac
import os
import shutil
import tempfile
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import requests
from cryptography.fernet import Fernet, InvalidToken
from flask import Flask, Response, jsonify, redirect, request, send_from_directory
from account_recovery import SupabaseRecoveryStore, create_recovery_blueprint
from consumer_job import attach_consumer_lines
from lookup_jobs import create_lookup_blueprint, refresh_subtrees
from recharge_push import create_recharge_push_blueprint

import scraper as scraper_module
from scraper import run_combined


SUPABASE_URL = os.getenv("SUPABASE_URL", "https://ymagjzwebshfnjiisrao.supabase.co").rstrip("/")
SUPABASE_ANON_KEY = os.getenv("SUPABASE_ANON_KEY", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
ENCRYPTION_KEY = os.getenv("NRC_CREDENTIAL_ENCRYPTION_KEY", "")
APP_ORIGINS = {
    origin.strip().rstrip("/")
    for origin in os.getenv(
        "APP_ORIGIN", "https://prepaid1215.github.io"
    ).split(",")
    if origin.strip()
}
APP_ORIGIN = next(iter(APP_ORIGINS))
CLOVA_OCR_SECRET_KEY = os.getenv("CLOVA_OCR_SECRET_KEY", "")
CLOVA_OCR_INVOKE_URL = os.getenv("CLOVA_OCR_INVOKE_URL", "")
WORKER_ID = os.getenv("WORKER_ID", f"cloud-{uuid.uuid4().hex[:8]}")
POLL_SECONDS = int(os.getenv("POLL_SECONDS", "300"))
RUN_BROWSER_WORKER = os.getenv("RUN_BROWSER_WORKER", "false").lower() == "true"

app = Flask(__name__)
if os.getenv("NRC_TEST_SITE") == "true":
    production_url = "https://ymagjzwebshfnjiisrao.supabase.co"
    if SUPABASE_URL.lower() == production_url or not SUPABASE_ANON_KEY.startswith("sb_publishable_") or not SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError("테스트 사이트에는 별도 Supabase 프로젝트와 테스트 키가 필요합니다.")
    frontend_dir = Path(__file__).resolve().with_name("frontend")
    if not frontend_dir.is_dir():
        frontend_dir = Path(__file__).resolve().parent.parent / "frontend"

    @app.get("/")
    def test_site_home():
        return redirect("/preview/index.html")

    @app.get("/preview/runtime-config.js")
    def test_site_config():
        config = {"supabaseUrl": SUPABASE_URL, "supabaseKey": SUPABASE_ANON_KEY, "cloudUrl": ""}
        return Response("window.nrcTestConfig = " + json.dumps(config) + ";",
                        mimetype="application/javascript", headers={"Cache-Control": "no-store"})

    @app.get("/preview/<path:asset>")
    def test_site_asset(asset):
        return send_from_directory(frontend_dir, asset, max_age=0)

app.register_blueprint(create_recovery_blueprint(
    SupabaseRecoveryStore(SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY),
    SUPABASE_SERVICE_ROLE_KEY, APP_ORIGINS,
))
worker_state = {"running": False, "job_id": None, "message": "대기 중", "error": None}
_wake_event = threading.Event()
_worker_started = False


def configured():
    return bool(SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY and ENCRYPTION_KEY)


def cors(response):
    origin = request.headers.get("Origin", "")
    if origin in APP_ORIGINS:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
        response.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return response


app.after_request(cors)


@app.route("/health", methods=["GET", "OPTIONS"])
def health():
    if request.method == "OPTIONS":
        return "", 204
    return jsonify({"ok": True, "configured": configured(), "worker": worker_state, "worker_id": WORKER_ID})


class AuthUnavailable(PermissionError):
    """Supabase 인증 서버가 일시적으로 응답하지 못했다. 세션 만료(401)와 구분해 503으로 답한다."""


def _auth_status(exc):
    return 503 if isinstance(exc, AuthUnavailable) else 401


def user_from_request():
    authorization = request.headers.get("Authorization", "")
    if not authorization.startswith("Bearer "):
        raise PermissionError("앱 로그인이 필요합니다.")
    response = None
    for attempt in range(2):
        try:
            response = requests.get(
                f"{SUPABASE_URL}/auth/v1/user",
                headers={"apikey": SUPABASE_ANON_KEY, "Authorization": authorization},
                timeout=20,
            )
        except requests.RequestException:
            response = None
        if response is not None and response.status_code < 500:
            break
        if attempt == 0:
            time.sleep(0.5)
    if response is None or response.status_code >= 500:
        raise AuthUnavailable("인증 서버가 잠시 응답하지 않습니다. 잠시 후 다시 시도해 주세요.")
    if response.status_code != 200:
        raise PermissionError("앱 로그인 세션이 만료되었습니다.")
    return response.json()


def admin_headers(prefer=None):
    headers = {
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    return headers


def admin_request(path, method="GET", body=None, prefer=None):
    response = requests.request(
        method,
        f"{SUPABASE_URL}/rest/v1/{path}",
        headers=admin_headers(prefer),
        json=body,
        timeout=60,
    )
    if response.status_code >= 300:
        raise RuntimeError(f"Supabase 요청 실패({response.status_code}): {response.text}")
    return response.json() if response.text else None


app.register_blueprint(create_recharge_push_blueprint(admin_request, user_from_request))


def user_rest_request(path):
    authorization = request.headers.get("Authorization", "")
    response = requests.get(
        f"{SUPABASE_URL}/rest/v1/{path}",
        headers={"apikey": SUPABASE_ANON_KEY, "Authorization": authorization},
        timeout=20,
    )
    if response.status_code >= 300:
        raise RuntimeError(f"PC 등록 확인 실패({response.status_code}): {response.text}")
    return response.json() if response.text else None


def cipher():
    try:
        derived = base64.urlsafe_b64encode(hashlib.sha256(ENCRYPTION_KEY.encode("utf-8")).digest())
        return Fernet(derived)
    except Exception as exc:
        raise RuntimeError("클라우드 암호화 키 설정이 올바르지 않습니다.") from exc


@app.route("/credentials", methods=["GET", "POST", "DELETE", "OPTIONS"])
def credentials():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        owner_id = user["id"]
        if request.method == "GET":
            rows = admin_request(
                f"nrc_cloud_credentials?owner_id=eq.{owner_id}&select=source_account_id,updated_at&order=updated_at.desc"
            ) or []
            return jsonify({"ok": True, "credentials": rows})
        if request.method == "DELETE":
            source_account_id = request.args.get("sourceAccountId", "").strip()
            if not source_account_id:
                return jsonify({"ok": False, "message": "삭제할 NRC 계정을 지정하세요."}), 400
            admin_request(
                f"nrc_cloud_credentials?owner_id=eq.{owner_id}&source_account_id=eq.{source_account_id}",
                "DELETE",
            )
            return jsonify({"ok": True})
        body = request.get_json(silent=True) or {}
        login_id, password = str(body.get("loginId", "")).strip(), str(body.get("password", ""))
        if len(login_id) < 3 or len(password) < 4:
            return jsonify({"ok": False, "message": "NRC 홈페이지 아이디와 비밀번호를 확인하세요."}), 400
        encrypted = cipher().encrypt(
            json.dumps({"loginId": login_id, "password": password}).encode("utf-8")
        ).decode("ascii")
        admin_request(
            "nrc_cloud_credentials?on_conflict=owner_id,source_account_id",
            "POST",
            {"owner_id": owner_id, "source_account_id": login_id, "encrypted_credentials": encrypted, "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())},
            "resolution=merge-duplicates,return=minimal",
        )
        _wake_event.set()
        return jsonify({"ok": True, "sourceAccountId": login_id})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


@app.route("/credentials/reveal", methods=["GET", "OPTIONS"])
def credentials_reveal():
    """이미 저장된 본인의 NRC 로그인정보를 복호화해 반환한다.
    로컬 NRC Sync 프로그램이 PC를 원클릭으로 자동 등록할 때만 쓰는 용도로,
    항상 요청자 본인(owner_id=본인)의 자격증명만 돌려준다."""
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        owner_id = user["id"]
        rows = admin_request(
            f"nrc_cloud_credentials?owner_id=eq.{owner_id}&select=source_account_id,encrypted_credentials&order=updated_at.desc"
        ) or []
        result = []
        for row in rows:
            try:
                data = json.loads(cipher().decrypt(row["encrypted_credentials"].encode("ascii")))
                result.append({
                    "sourceAccountId": row["source_account_id"],
                    "loginId": data.get("loginId", row["source_account_id"]),
                    "password": data.get("password", ""),
                })
            except InvalidToken:
                continue
        return jsonify({"ok": True, "credentials": result})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


def is_app_admin(user_id):
    rows = admin_request(f"app_admins?user_id=eq.{user_id}&select=user_id") or []
    return bool(rows)


def _is_online(row):
    if row.get("revoked_at") or not row.get("collector_version"):
        return False
    if row.get("status") not in ("ONLINE", "BUSY"):
        return False
    try:
        seen = datetime.fromisoformat(str(row["last_seen_at"]).replace("Z", "+00:00"))
    except (KeyError, ValueError):
        return False
    return (datetime.now(timezone.utc) - seen).total_seconds() < 45


@app.route("/devices", methods=["GET", "OPTIONS"])
def devices():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        base = "id,owner_id,device_name,status,last_seen_at,revoked_at,collector_version"
        try:
            rows = admin_request(f"nrc_sync_devices?select={base},hidden_at&order=last_seen_at.desc") or []
        except RuntimeError:
            # RUN_049(hidden_at)를 아직 적용하지 않은 DB에서도 목록은 보이게 한다.
            rows = admin_request(f"nrc_sync_devices?select={base}&order=last_seen_at.desc") or []
        rows = [row for row in rows if not row.get("hidden_at")]
        admin = is_app_admin(user["id"])
        visible = rows if admin else [row for row in rows if row["owner_id"] == user["id"]]
        online = sum(1 for row in rows if _is_online(row))
        return jsonify({"ok": True, "devices": visible, "isAdmin": admin,
                        "summary": {"total": sum(not row.get("revoked_at") for row in rows), "online": online},
                        "cloudWorker": {
                            "name": "Railway 클라우드 수집기",
                            "online": bool(_worker_started and configured() and RUN_BROWSER_WORKER),
                        }})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


def owned_device(user_id, device_id, active=True):
    device_id = str(uuid.UUID(str(device_id)))
    suffix = "&revoked_at=is.null" if active else ""
    rows = admin_request(f"nrc_sync_devices?id=eq.{device_id}&owner_id=eq.{user_id}&select=*{suffix}") or []
    if not rows:
        raise PermissionError("등록되지 않았거나 등록 해제된 PC입니다.")
    return rows[0]


def _unhide_device(device_id):
    try:
        admin_request(f"nrc_sync_devices?id=eq.{device_id}", "PATCH", {"hidden_at": None})
    except RuntimeError:
        pass  # RUN_049 적용 전에는 숨김 칸이 없다


@app.route("/devices/<uuid:device_id>", methods=["DELETE", "OPTIONS"])
def delete_device(device_id):
    """목록에서 삭제. 행은 남기고 등록을 해제한 채 숨긴다(구버전이 다시 등록하지 못하게)."""
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        rows = admin_request(
            f"nrc_sync_devices?id=eq.{device_id}&select=id,owner_id,status,last_seen_at,revoked_at,collector_version") or []
        if not rows:
            return jsonify(ok=False, message="PC를 찾을 수 없습니다."), 404
        row = rows[0]
        if row["owner_id"] != user["id"] and not is_app_admin(user["id"]):
            return jsonify(ok=False, message="본인 PC 또는 관리자 권한이 필요합니다."), 403
        if _is_online(row):
            return jsonify(ok=False, message="지금 온라인인 PC는 삭제할 수 없습니다. 먼저 등록 해제한 뒤 삭제해 주세요."), 409
        if not row.get("revoked_at"):
            admin_request("rpc/set_pc_registration", "POST", {
                "p_actor":user["id"], "p_device":str(device_id), "p_enabled":False})
        admin_request(f"nrc_sync_devices?id=eq.{device_id}", "PATCH",
                      {"hidden_at": datetime.now(timezone.utc).isoformat()})
        return jsonify(ok=True)
    except PermissionError as exc:
        return jsonify(ok=False, message=str(exc)), _auth_status(exc)
    except RuntimeError as exc:
        text = str(exc)
        if "hidden_at" in text:
            return jsonify(ok=False, message="Supabase에서 RUN_049_PC_HIDE.sql을 먼저 실행해 주세요."), 500
        return jsonify(ok=False, message=text), 500
    except Exception as exc:
        return jsonify(ok=False, message=str(exc)), 500


@app.route("/devices/<uuid:device_id>/registration", methods=["POST", "DELETE", "OPTIONS"])
def device_registration(device_id):
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        rows = admin_request(f"nrc_sync_devices?id=eq.{device_id}&select=id,owner_id") or []
        if not rows:
            return jsonify(ok=False, message="PC를 찾을 수 없습니다."), 404
        if rows[0]["owner_id"] != user["id"] and not is_app_admin(user["id"]):
            return jsonify(ok=False, message="본인 PC 또는 관리자 권한이 필요합니다."), 403
        admin_request("rpc/set_pc_registration", "POST", {
            "p_actor":user["id"], "p_device":str(device_id), "p_enabled":request.method == "POST"})
        if request.method == "POST":
            _unhide_device(str(device_id))
        return jsonify(ok=True)
    except PermissionError as exc:
        return jsonify(ok=False, message=str(exc)), _auth_status(exc)
    except Exception as exc:
        return jsonify(ok=False, message=str(exc)), 500


@app.route("/devices/register", methods=["POST", "OPTIONS"])
def register_pc():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        body = request.get_json(silent=True) or {}
        device_id = str(uuid.UUID(str(body.get("deviceId", ""))))
        rows = admin_request(f"nrc_sync_devices?id=eq.{device_id}&select=id,owner_id") or []
        if rows and rows[0]["owner_id"] != user["id"]:
            return jsonify(ok=False, message="다른 계정의 PC입니다."), 403
        if rows:
            admin_request("rpc/set_pc_registration", "POST", {"p_actor":user["id"], "p_device":device_id, "p_enabled":True})
        metadata = dict(owner_id=user["id"], device_name=str(body.get("deviceName", "PC"))[:100],
                        source_account_id=str(body.get("sourceAccountId", ""))[:100],
                        collector_version=str(body.get("collectorVersion", ""))[:80],
                        status="ONLINE", last_seen_at=datetime.now(timezone.utc).isoformat())
        if rows:
            admin_request(f"nrc_sync_devices?id=eq.{device_id}", "PATCH", metadata)
            _unhide_device(device_id)
        else:
            admin_request("nrc_sync_devices", "POST", {"id":device_id, **metadata})
        return jsonify(ok=True)
    except PermissionError as exc:
        return jsonify(ok=False, message=str(exc)), _auth_status(exc)
    except (ValueError, TypeError):
        return jsonify(ok=False, message="PC 정보가 올바르지 않습니다."), 400
    except Exception as exc:
        return jsonify(ok=False, message=str(exc)), 500


@app.route("/worker/heartbeat", methods=["POST", "OPTIONS"])
def pc_heartbeat():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        body = request.get_json(silent=True) or {}
        device = owned_device(user["id"], body.get("deviceId"), active=False)
        if device.get("revoked_at"):
            return jsonify(ok=True, revoked=True)
        status = body.get("status", "ONLINE")
        if status not in ("ONLINE", "BUSY", "OFFLINE", "ERROR"):
            return jsonify(ok=False, message="잘못된 PC 상태입니다."), 400
        # Conditional update cannot resurrect a device revoked between the read and write.
        admin_request(f"nrc_sync_devices?id=eq.{device['id']}&revoked_at=is.null", "PATCH", {
            "status":status, "last_seen_at":datetime.now(timezone.utc).isoformat(),
            "collector_version":str(body.get("collectorVersion", ""))[:80],
            "last_error":str(body.get("error") or "")[:1000] or None})
        return jsonify(ok=True, revoked=False)
    except PermissionError as exc:
        return jsonify(ok=False, message=str(exc)), _auth_status(exc)
    except (ValueError, TypeError):
        return jsonify(ok=False, message="PC 정보가 올바르지 않습니다."), 400
    except Exception as exc:
        return jsonify(ok=False, message=str(exc)), 500


@app.route("/wake", methods=["POST", "OPTIONS"])
def wake():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user_from_request()
        _wake_event.set()
        return jsonify({"ok": True})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)


@app.route("/ocr/visit-form", methods=["POST", "OPTIONS"])
def ocr_visit_form():
    """센터방문 개통 요청서 이미지를 네이버 CLOVA OCR(General)로 인식해
    라벨-값 표를 줄 단위 텍스트로 재구성해 돌려준다. 프론트의 표 파서가
    그대로 재사용할 수 있게, CLOVA가 주는 lineBreak 힌트로 줄바꿈을 만든다."""
    if request.method == "OPTIONS":
        return "", 204
    try:
        user_from_request()
        if not (CLOVA_OCR_SECRET_KEY and CLOVA_OCR_INVOKE_URL):
            return jsonify({"ok": False, "message": "CLOVA OCR이 아직 설정되지 않았습니다."}), 503
        file = request.files.get("image")
        if not file:
            return jsonify({"ok": False, "message": "이미지 파일이 없습니다."}), 400
        image_bytes = file.read()
        if len(image_bytes) > 10 * 1024 * 1024:
            return jsonify({"ok": False, "message": "이미지 파일이 너무 큽니다(10MB 이하만 가능)."}), 400
        ext = (file.filename or "").rsplit(".", 1)[-1].lower() if "." in (file.filename or "") else ""
        image_format = ext if ext in ("jpg", "jpeg", "png", "pdf", "tiff") else "jpg"
        payload = {
            "version": "V2",
            "requestId": str(uuid.uuid4()),
            "timestamp": int(time.time() * 1000),
            "lang": "ko",
            "images": [
                {
                    "format": image_format,
                    "name": "visit-form",
                    "data": base64.b64encode(image_bytes).decode("ascii"),
                }
            ],
        }
        response = requests.post(
            CLOVA_OCR_INVOKE_URL,
            headers={"X-OCR-SECRET": CLOVA_OCR_SECRET_KEY, "Content-Type": "application/json"},
            json=payload,
            timeout=30,
        )
        if response.status_code != 200:
            return jsonify({"ok": False, "message": f"CLOVA OCR 요청 실패({response.status_code})"}), 502
        result = response.json()
        fields = (result.get("images") or [{}])[0].get("fields") or []
        lines, current = [], []
        for field in fields:
            current.append(str(field.get("inferText", "")))
            if field.get("lineBreak"):
                lines.append(" ".join(current))
                current = []
        if current:
            lines.append(" ".join(current))
        return jsonify({"ok": True, "text": "\n".join(lines)})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


def patch_job(job_id, values):
    admin_request(
        f"nrc_sync_jobs?id=eq.{job_id}", "PATCH", {**values, "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, "return=minimal"
    )


def claim_job():
    rows = admin_request("rpc/claim_cloud_sync_job", "POST", {"p_worker_id": WORKER_ID}) or []
    return rows[0] if rows else None


def load_credentials(owner_id, source_account_id):
    rows = admin_request(
        f"nrc_cloud_credentials?owner_id=eq.{owner_id}&source_account_id=eq.{source_account_id}&select=encrypted_credentials"
    ) or []
    if not rows:
        raise RuntimeError("클라우드에 저장된 NRC 로그인 정보가 없습니다.")
    try:
        return json.loads(cipher().decrypt(rows[0]["encrypted_credentials"].encode("ascii")))
    except InvalidToken as exc:
        raise RuntimeError("저장된 NRC 로그인 정보를 복호화할 수 없습니다.") from exc


def load_tracked_members(owner_id, source_account_id):
    """수집 때 함께 조회할 '표에 등록한 하위 회원' 목록(RUN_052의 nrc_tracked_members).

    표가 아직 없거나 조회에 실패해도 수집 자체는 막지 않는다. 빈 목록을 돌려준다.
    """
    try:
        rows = admin_request(
            f"nrc_tracked_members?owner_id=eq.{owner_id}&source_account_id=eq.{quote(str(source_account_id), safe='')}"
            "&select=user_id,user_name,rank_cd,rank_name&order=created_at"
        ) or []
    except Exception as exc:
        print(f"등록 회원 목록을 읽지 못해 건너뜁니다: {exc}")
        return []
    tracked = []
    for row in rows[:150]:
        user_id = str(row.get("user_id") or "")
        if not user_id.isdigit():
            continue
        tracked.append({
            "userId": user_id,
            "userName": str(row.get("user_name") or "")[:30],
            "rankCd": str(row.get("rank_cd") or "")[:4],
            "rankName": str(row.get("rank_name") or "")[:20],
        })
    return tracked


def pc_worker_id(user_id, device_id):
    clean_device_id = str(device_id or "").strip()
    if len(clean_device_id) < 8:
        raise ValueError("PC 장치 정보가 올바르지 않습니다.")
    return f"pc-pool:{user_id}:{clean_device_id}"


def lease_token(job_id, worker_id):
    return hmac.new(
        ENCRYPTION_KEY.encode("utf-8"),
        f"{job_id}|{worker_id}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()



CONSUMER_ACCOUNT_COLUMNS = "id,source_account_id,seller_name,last_collected_at,last_kt,last_lg"


def consumer_accounts_for(owner, credentials=False):
    columns = CONSUMER_ACCOUNT_COLUMNS + ",encrypted_credentials" if credentials else CONSUMER_ACCOUNT_COLUMNS
    return admin_request(
        f"nrc_consumer_accounts?owner_id=eq.{owner}&encrypted_credentials=not.is.null"
        f"&select={columns}&order=seller_name.asc,id.asc"
    ) or []


@app.route("/consumer/accounts", methods=["GET", "POST", "DELETE", "OPTIONS"])
def consumer_accounts():
    if request.method == "OPTIONS":
        return "", 204
    try:
        owner = user_from_request()["id"]
        if not is_app_admin(owner):
            return jsonify(ok=False, message="관리자만 소비자 수집 계정을 관리할 수 있습니다."), 403
        if request.method == "GET":
            return jsonify(ok=True, accounts=consumer_accounts_for(owner))
        body = request.get_json(silent=True) or {}
        account_id = body.get("id") if request.method == "POST" else request.args.get("id")
        if account_id:
            account_id = str(uuid.UUID(str(account_id)))
            target = f"nrc_consumer_accounts?id=eq.{account_id}&owner_id=eq.{owner}&encrypted_credentials=not.is.null"
        if request.method == "DELETE":
            if not account_id:
                raise ValueError()
            admin_request(target, "PATCH", {"encrypted_credentials": None}, "return=minimal")
            return jsonify(ok=True)
        name = str(body.get("sellerName") or "").strip()
        password = str(body.get("password") or "")
        login_id = str(body.get("loginId") or "").strip()
        if not 1 <= len(name) <= 80 or len(password) > 256 or (password and len(password) < 4):
            raise ValueError()
        updates = {"seller_name": name, "updated_at": datetime.now(timezone.utc).isoformat()}
        accounts = consumer_accounts_for(owner)
        if account_id:
            existing = next((a for a in accounts if a["id"] == account_id), None)
            if not existing:
                return jsonify(ok=False, message="등록된 소비자 수집 계정을 찾지 못했습니다."), 404
            login_id = existing["source_account_id"]
        elif len(accounts) >= 10:
            return jsonify(ok=False, message="소비자 수집 계정은 최대 10개까지 등록할 수 있습니다."), 400
        elif not 3 <= len(login_id) <= 128 or not password:
            raise ValueError()
        elif any(a["source_account_id"] == login_id for a in accounts):
            return jsonify(ok=False, message="이미 등록한 계정입니다. 목록에서 수정해 주세요."), 409
        if password:
            if not ENCRYPTION_KEY:
                raise RuntimeError("암호화 키 미설정")
            updates["encrypted_credentials"] = cipher().encrypt(
                json.dumps({"loginId": login_id, "password": password}).encode("utf-8")
            ).decode("ascii")
        if account_id:
            admin_request(target, "PATCH", updates, "return=minimal")
        else:
            admin_request("nrc_consumer_accounts?on_conflict=owner_id,source_account_id", "POST",
                          {**updates, "owner_id": owner, "source_account_id": login_id},
                          "resolution=merge-duplicates,return=minimal")
        return jsonify(ok=True)
    except PermissionError:
        return jsonify(ok=False, message="관리 앱 로그인 상태를 확인해 주세요."), 401
    except (TypeError, ValueError):
        return jsonify(ok=False, message="매출자 이름과 NRC 로그인 정보를 확인해 주세요."), 400
    except Exception:
        return jsonify(ok=False, message="소비자 수집 계정 처리에 실패했습니다."), 500


@app.route("/consumer/batches", methods=["GET", "POST", "OPTIONS"])
def consumer_batches():
    if request.method == "OPTIONS":
        return "", 204
    try:
        owner = user_from_request()["id"]
        if not is_app_admin(owner):
            return jsonify(ok=False, message="관리자만 소비자 회선을 수집할 수 있습니다."), 403
        if request.method == "GET":
            job_id = request.args.get("id")
            suffix = f"&id=eq.{uuid.UUID(job_id)}" if job_id else ""
            jobs = admin_request(
                f"nrc_consumer_batches?owner_id=eq.{owner}{suffix}"
                "&select=id,status,results,requested_at,started_at,completed_at&order=requested_at.desc&limit=1"
            ) or []
            return jsonify(ok=True, job=jobs[0] if jobs else None)
        body = request.get_json(silent=True) or {}
        preferred = body.get("preferredDevice")
        result = admin_request("rpc/queue_nrc_consumer_batch", "POST", {
            "p_owner": owner, "p_job": str(uuid.UUID(str(body.get("requestId")))),
            "p_preferred": str(uuid.UUID(preferred)) if preferred else None,
        })
        if not result or not result.get("id"):
            message = "소비자 수집 계정을 먼저 등록해 주세요." if (result or {}).get("code") == "NO_ACCOUNTS" else "등록한 소비자 계정 수를 확인해 주세요."
            return jsonify(ok=False, message=message), 400
        return jsonify(ok=True, id=result["id"])
    except PermissionError:
        return jsonify(ok=False, message="관리 앱 로그인 상태를 확인해 주세요."), 401
    except (TypeError, ValueError):
        return jsonify(ok=False, message="수집 요청 정보가 올바르지 않습니다."), 400
    except Exception:
        return jsonify(ok=False, message="소비자 회선 수집 요청을 처리하지 못했습니다."), 500


def claim_consumer_job(owner, device):
    rows = admin_request("rpc/claim_nrc_consumer_batch", "POST", {"p_owner": owner, "p_device": device}) or []
    if not rows:
        return None
    job = rows[0]
    try:
        accounts = {row["id"]: row for row in consumer_accounts_for(owner, credentials=True)}
    except Exception:
        accounts = None
    items = []
    for account_id in job["account_ids"]:
        account = accounts.get(account_id) if accounts is not None else None
        item = {"id": account_id}
        if accounts is None:
            item["error"] = "CREDENTIALS_UNAVAILABLE"
        elif account is None:
            item["error"] = "ACCOUNT_REMOVED"
        else:
            try:
                item["credentials"] = json.loads(cipher().decrypt(account["encrypted_credentials"].encode("ascii")))
            except (InvalidToken, ValueError, TypeError, KeyError):
                item["error"] = "CREDENTIALS_UNAVAILABLE"
        items.append(item)
    return {"id": job["id"], "kind": "consumer-batch", "accounts": items,
            "leaseToken": lease_token(job["id"], pc_worker_id(owner, device))}


@app.route("/worker/consumer-complete", methods=["POST", "OPTIONS"])
def consumer_worker_complete():
    if request.method == "OPTIONS":
        return "", 204
    try:
        owner = user_from_request()["id"]
        body = request.get_json(silent=True) or {}
        device = str(uuid.UUID(str(body.get("deviceId"))))
        job_id = str(uuid.UUID(str(body.get("jobId"))))
        worker_id = pc_worker_id(owner, device)
        if not hmac.compare_digest(str(body.get("leaseToken", "")), lease_token(job_id, worker_id)):
            return jsonify(ok=False, message="소비자 회선 작업 인증이 만료되었습니다."), 403
        items = body.get("items")
        if not isinstance(items, dict) or len(items) > 10:
            raise ValueError()
        result = admin_request("rpc/complete_nrc_consumer_batch", "POST", {
            "p_owner": owner, "p_device": device, "p_job": job_id, "p_items": items,
        })
        return jsonify(result)
    except PermissionError:
        return jsonify(ok=False, message="관리 앱 로그인 상태를 확인해 주세요."), 401
    except (ValueError, TypeError):
        return jsonify(ok=False, message="소비자 회선 결과 형식이 올바르지 않습니다."), 400
    except Exception:
        return jsonify(ok=False, message="소비자 회선 결과 저장 요청에 실패했습니다."), 500


@app.route("/worker/claim", methods=["POST", "OPTIONS"])
def worker_claim():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        body = request.get_json(silent=True) or {}
        device_id = str(body.get("deviceId", "")).strip()
        owned_device(user["id"], device_id)
        if body.get("lineMetricsVersion") != 2 or not body.get("collectorVersion"):
            return jsonify(ok=True, job=None, updateRequired=True)
        worker_id = pc_worker_id(user["id"], device_id)
        rows = admin_request(
            "rpc/claim_cloud_sync_job", "POST", {"p_worker_id": worker_id}
        ) or []
        if not rows:
            if body.get("consumerBatchVersion") == 1:
                return jsonify(ok=True, job=claim_consumer_job(user["id"], device_id))
            return jsonify({"ok": True, "job": None})
        job = rows[0]
        try:
            credentials = load_credentials(job["owner_id"], job["source_account_id"])
        except Exception as exc:
            patch_job(
                job["id"],
                {
                    "status": "ERROR",
                    "completed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "message": "공유 수집 승인정보 확인 실패",
                    "error": str(exc)[:4000],
                },
            )
            raise
        admin_request("rpc/start_pc_sync_job", "POST", {
            "p_actor":user["id"], "p_device":device_id, "p_job":job["id"]})
        tracked_members = load_tracked_members(job["owner_id"], job["source_account_id"])
        return jsonify(
            {
                "ok": True,
                "job": {
                    "id": job["id"],
                    "ownerId": job["owner_id"],
                    "sourceAccountId": job["source_account_id"],
                    "credentials": credentials,
                    "trackedMembers": tracked_members,
                    "leaseToken": lease_token(job["id"], worker_id),
                },
            }
        )
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


@app.route("/worker/progress", methods=["POST", "OPTIONS"])
def worker_progress():
    """수집 PC가 진행 상황(예: 등록 회원 37/80명)을 작업 메시지로 올린다. 진행 중인 작업에만 쓴다."""
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        body = request.get_json(silent=True) or {}
        job_id = str(body.get("jobId", "")).strip()
        worker_id = pc_worker_id(user["id"], body.get("deviceId"))
        if not job_id or not hmac.compare_digest(str(body.get("leaseToken", "")), lease_token(job_id, worker_id)):
            raise PermissionError("수집 작업 인증이 만료되었습니다.")
        owned_device(user["id"], str(uuid.UUID(str(body.get("deviceId", "")))))
        message = " ".join(str(body.get("message") or "").split())[:200]
        if message:
            job_uuid = str(uuid.UUID(job_id))
            admin_request(
                f"nrc_sync_jobs?id=eq.{job_uuid}&status=eq.RUNNING", "PATCH",
                {"message": message, "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())},
                "return=minimal",
            )
        return jsonify({"ok": True})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except (ValueError, TypeError):
        return jsonify({"ok": False, "message": "작업 정보가 올바르지 않습니다."}), 400
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


@app.route("/worker/complete", methods=["POST", "OPTIONS"])
def worker_complete():
    if request.method == "OPTIONS":
        return "", 204
    try:
        user = user_from_request()
        body = request.get_json(silent=True) or {}
        job_id = str(body.get("jobId", "")).strip()
        worker_id = pc_worker_id(user["id"], body.get("deviceId"))
        supplied_lease = str(body.get("leaseToken", ""))
        if not job_id or not hmac.compare_digest(
            supplied_lease, lease_token(job_id, worker_id)
        ):
            raise PermissionError("수집 작업 인증이 만료되었습니다.")
        device_id = str(uuid.UUID(str(body.get("deviceId", ""))))
        owned_device(user["id"], device_id)
        result = admin_request("rpc/complete_pc_sync_job", "POST", {
            "p_actor":user["id"], "p_device":device_id, "p_job":str(uuid.UUID(job_id)),
            "p_payload":body.get("payload") or {}, "p_error":str(body.get("error") or "").strip(),
        })
        return jsonify(result or {"ok":True})
    except PermissionError as exc:
        return jsonify({"ok": False, "message": str(exc)}), _auth_status(exc)
    except Exception as exc:
        return jsonify({"ok": False, "message": str(exc)}), 500


def process_job(job):
    credentials = load_credentials(job["owner_id"], job["source_account_id"])
    temp_dir = Path(tempfile.mkdtemp(prefix="nrc-cloud-"))
    worker_state.update(running=True, job_id=job["id"], message="NRC 클라우드 수집 중...", error=None)
    patch_job(job["id"], {"status": "RUNNING", "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "message": "클라우드 Playwright 수집 중...", "error": None})
    try:
        scraper_module.DATA_DIR = temp_dir
        scraper_module.USER_ID = credentials["loginId"]
        scraper_module.USER_PW = credentials["password"]
        run_combined()
        data = json.loads((temp_dir / "combined_latest.json").read_text(encoding="utf-8"))
        data = attach_consumer_lines(data, temp_dir)
        collected_account = str(data.get("sourceAccountId") or credentials["loginId"]).strip()
        if collected_account != credentials["loginId"]:
            raise RuntimeError(f"요청 계정과 수집 계정이 달라 저장을 중단했습니다: {collected_account}")
        snapshots = admin_request(
            "nrc_sync_snapshots",
            "POST",
            {"owner_id": job["owner_id"], "source_account_id": collected_account, "snapshot_type": "combined", "payload": data, "collected_at": data.get("수집일시") or data.get("collectedAt")},
            "return=representation",
        )
        patch_job(job["id"], {"status": "SUCCESS", "snapshot_id": snapshots[0]["id"], "completed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "message": "클라우드 수집 완료", "error": None})
        worker_state.update(running=False, job_id=None, message="최근 수집 완료", error=None)
    except Exception as exc:
        message = str(exc)
        patch_job(job["id"], {"status": "ERROR", "completed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "message": "클라우드 수집 실패", "error": message})
        worker_state.update(running=False, job_id=None, message="최근 수집 실패", error=message)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


_last_metrics_day = None


_last_metrics_attempt = 0.0


def capture_daily_metrics_once_per_day():
    """한국시간 오전 6시 30분 이후 하루 한 번 최근 3일의 일일 기록을 만든다. DB 함수가 날짜·종류별 중복을 막는다.

    일반 기록은 그날 18~24시, 마감일의 최종마감 기록은 다음 날 0~6시의 마지막 수집을 쓴다(RUN_053).
    새벽 수집 시간대(0~6시)가 끝난 뒤에 만들고, 서버가 잠들어 있어 놓친 날을 보정하려고 어제부터 3일 전까지 모두 부른다.
    일부가 실패하면 나머지를 마저 시도한 뒤 오류를 올리고, 같은 날 10분 간격으로만 다시 시도한다.
    """
    global _last_metrics_day, _last_metrics_attempt
    now_kst = datetime.now(timezone(timedelta(hours=9)))
    today = now_kst.date()
    if (now_kst.hour, now_kst.minute) < (6, 30) or _last_metrics_day == today:
        return
    if time.time() - _last_metrics_attempt < 600:
        return
    _last_metrics_attempt = time.time()
    first_error = None
    for days_ago in (3, 2, 1):
        capture_date = today - timedelta(days=days_ago)
        try:
            admin_request("rpc/capture_daily_nrc_metrics", "POST", {"p_date": capture_date.isoformat()})
        except Exception as exc:
            first_error = first_error or exc
    if first_error:
        raise first_error
    _last_metrics_day = today


_last_subtree_day = None
_last_subtree_attempt = 0.0


def refresh_subtrees_once_per_day():
    """한국시간 7시 이후 하루 한 번, 오래된 사람별 계보도를 다시 가져오는 작업을 만든다(수집 PC가 차례로 처리)."""
    global _last_subtree_day, _last_subtree_attempt
    now_kst = datetime.now(timezone(timedelta(hours=9)))
    if now_kst.hour < 7 or _last_subtree_day == now_kst.date():
        return
    if time.time() - _last_subtree_attempt < 600:
        return
    _last_subtree_attempt = time.time()
    refresh_subtrees(admin_request, lambda: _wake_event.set())
    _last_subtree_day = now_kst.date()


def worker_loop():
    while True:
        try:
            if not configured():
                time.sleep(10)
                continue
            admin_request("rpc/enqueue_due_cloud_schedules", "POST", {})
            try:
                capture_daily_metrics_once_per_day()
            except Exception as exc:
                # 아직 SQL(RUN_051)이 적용되지 않았거나 일시 오류여도 수집 배정은 계속한다.
                worker_state.update(error=f"일별 실적 기록 오류: {exc}")
            try:
                refresh_subtrees_once_per_day()
            except Exception as exc:
                # 표(20261213090000_subtree_views.sql)가 아직 없거나 일시 오류여도 수집 배정은 계속한다.
                worker_state.update(error=f"계보도 자동 갱신 오류: {exc}")
            if RUN_BROWSER_WORKER:
                job = claim_job()
                if job:
                    process_job(job)
                    continue
            else:
                worker_state.update(
                    running=False,
                    job_id=None,
                    message="승인된 Windows PC에 수집 작업 배정 중",
                    error=None,
                )
        except Exception as exc:
            worker_state.update(running=False, message="클라우드 작업 확인 오류", error=str(exc))
        _wake_event.wait(POLL_SECONDS)
        _wake_event.clear()


def start_worker():
    global _worker_started
    if not _worker_started:
        threading.Thread(target=worker_loop, daemon=True).start()
        _worker_started = True


# 기록 탭 "NRC에서 찾기"를 서버 대기열 작업으로 처리한다(RUN_060). 위쪽 함수들이 모두 정의된 뒤에 등록한다.
app.register_blueprint(create_lookup_blueprint({
    "user_from_request": user_from_request,
    "auth_status": _auth_status,
    "admin_request": admin_request,
    "owned_device": owned_device,
    "load_credentials": load_credentials,
    "is_online": _is_online,
    "wake": lambda: _wake_event.set(),
}))

start_worker()
