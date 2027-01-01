"""NRC 회원 찾기(기록 탭 "NRC에서 찾기")를 서버 대기열 작업으로 처리하는 Flask 블루프린트.

요청한 사람 PC에 NRC Sync가 없어도 승인된 다른 PC가 대신 찾는다. 결과는 요청자 본인만 읽는다.
표는 RUN_060의 nrc_lookup_jobs. cloud_service.py가 필요한 함수를 넘겨 주며 등록한다.
"""

import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from flask import Blueprint, jsonify, request

LOOKUP_MIN_COLLECTOR = "20261130"  # 이 버전 이상의 수집기만 찾기 작업을 처리한다(날짜 접두어 비교)
SUBTREE_MIN_COLLECTOR = "20261213"  # 기준 회원 계보(kind='subtree')는 이 버전 이상만 처리한다
SUBTREE_RUN_SECONDS = 420  # 기준 회원 계보는 계보 + 회원별 매출을 읽어 오래 걸린다
LOOKUP_QUEUE_SECONDS = 120  # 이 시간 안에 아무 PC도 집어가지 않으면 실패로 본다
LOOKUP_RUN_SECONDS = 240  # 집어간 뒤 이 시간 안에 끝나지 않으면 실패로 본다
LOOKUP_OWN_PC_FIRST_SECONDS = 15  # 요청자 본인 PC가 켜져 있으면 처음 이 시간은 그 PC가 먼저 집는다
LOOKUP_MAX_ACTIVE = 3
BACKGROUND_QUEUE_SECONDS = 12 * 3600  # 서버가 만든 자동 갱신 작업(background)은 PC가 켜질 때까지 오래 기다린다
SUBTREE_REFRESH_HOURS = 20  # 사람별 계보도는 이 시간보다 오래된 것만 매일 다시 가져온다
SUBTREE_REFRESH_PER_OWNER = 40  # 한 사람이 하루에 자동으로 다시 가져오는 계보도 수 상한


def subtree_view_row(job, result):
    """끝난 계보 작업(kind='subtree')의 결과를 nrc_subtree_views 한 줄로. 계보가 비었으면 None."""
    rows = (result or {}).get("rstLst") or []
    if not isinstance(rows, list) or not rows:
        return None
    root_id = "".join(ch for ch in str(result.get("rootId") or job.get("target_user_id") or "") if ch.isdigit())
    if not root_id:
        return None
    members = result.get("members") or []
    return {
        "owner_id": job["owner_id"],
        "source_account_id": str(result.get("sourceAccountId") or job.get("source_account_id") or ""),
        "root_id": root_id,
        "root_name": str(result.get("rootName") or job.get("name") or "")[:60],
        "rank_cd": job.get("target_rank_cd"),
        "pay_date": str(result.get("payDate") or "")[:16] or None,
        "total": int(result.get("total") or len(rows)),
        "sales_count": int(result.get("salesCount") if result.get("salesCount") is not None else len(members)),
        "rst_lst": rows,
        "members": members,
        "fetched_at": now_iso(),
        "auto_refresh": True,
    }


def plan_subtree_refresh(views, active_jobs, now=None):
    """매일 다시 가져올 계보도 작업 목록. views: auto_refresh가 켜진 nrc_subtree_views 줄,
    active_jobs: 아직 끝나지 않은 계보 작업(owner_id, target_user_id). 이미 대기 중인 것과 최근 것은 뺀다."""
    now = now or datetime.now(timezone.utc)
    busy = {(str(j.get("owner_id")), str(j.get("target_user_id"))) for j in active_jobs or []}
    per_owner = {}
    plan = []
    for view in sorted(views or [], key=lambda v: str(v.get("fetched_at") or "")):
        owner, root = str(view.get("owner_id")), str(view.get("root_id") or "")
        if not root or (owner, root) in busy:
            continue
        try:
            fetched = datetime.fromisoformat(str(view.get("fetched_at")).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            fetched = None
        if fetched and (now - fetched).total_seconds() < SUBTREE_REFRESH_HOURS * 3600:
            continue
        if per_owner.get(owner, 0) >= SUBTREE_REFRESH_PER_OWNER:
            continue
        per_owner[owner] = per_owner.get(owner, 0) + 1
        busy.add((owner, root))
        plan.append({
            "owner_id": owner, "name": (str(view.get("root_name") or "") or root)[:30],
            "source_account_id": view.get("source_account_id") or "", "kind": "subtree",
            "target_user_id": root, "target_rank_cd": view.get("rank_cd") or None, "background": True,
        })
    return plan


def refresh_subtrees(admin_request, wake=None):
    """auto_refresh가 켜진 사람별 계보도 중 오래된 것을 다시 가져오는 background 작업을 만든다. 만든 수를 돌려준다.
    표(20261213090000_subtree_views.sql)가 없으면 예외가 나며, 호출한 쪽이 기록만 하고 넘어간다."""
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=SUBTREE_REFRESH_HOURS)).isoformat()
    views = admin_request(
        f"nrc_subtree_views?auto_refresh=is.true&fetched_at=lt.{quote(cutoff, safe='')}"
        "&select=owner_id,source_account_id,root_id,root_name,rank_cd,fetched_at&order=fetched_at&limit=1000"
    ) or []
    if not views:
        return 0
    stale = (datetime.now(timezone.utc) - timedelta(seconds=BACKGROUND_QUEUE_SECONDS)).isoformat()
    # 너무 오래 대기한 자동 작업은 정리하고(PC가 하루 종일 꺼져 있던 경우), 남은 대기·진행 작업과는 겹치지 않게 한다.
    admin_request(f"nrc_lookup_jobs?background=is.true&status=eq.QUEUED&created_at=lt.{quote(stale, safe='')}", "PATCH",
                  {"status": "ERROR", "error": "자동 갱신 작업을 받아 갈 수집 PC가 없었습니다.", "completed_at": now_iso()},
                  "return=minimal")
    stuck = (datetime.now(timezone.utc) - timedelta(seconds=SUBTREE_RUN_SECONDS * 2)).isoformat()
    admin_request(f"nrc_lookup_jobs?background=is.true&status=eq.RUNNING&claimed_at=lt.{quote(stuck, safe='')}", "PATCH",
                  {"status": "ERROR", "error": "수집 PC가 시간 안에 계보를 돌려주지 않았습니다.", "completed_at": now_iso()},
                  "return=minimal")
    active = admin_request("nrc_lookup_jobs?kind=eq.subtree&status=in.(QUEUED,RUNNING)&select=owner_id,target_user_id") or []
    plan = plan_subtree_refresh(views, active)
    created = 0
    for job in plan:
        try:
            admin_request("nrc_lookup_jobs", "POST", job, "return=minimal")
            created += 1
        except RuntimeError as exc:
            # 코디네이터가 둘(Render·Railway)이라 같은 순간 같은 작업을 만들 수 있다.
            # DB 부분 유니크 인덱스(20270101090000)가 막은 중복은 오류가 아니라 이미 만든 것으로 본다.
            if "409" not in str(exc) and "duplicate" not in str(exc).lower():
                raise
    if created and wake:
        wake()
    return created


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def age_seconds(value):
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(str(value).replace("Z", "+00:00"))).total_seconds()
    except (TypeError, ValueError):
        return 0.0


def create_lookup_blueprint(deps):
    """deps: user_from_request, auth_status, admin_request, owned_device, load_credentials, is_online, wake."""
    bp = Blueprint("lookup_jobs", __name__)
    user_from_request = deps["user_from_request"]
    auth_status = deps["auth_status"]
    admin_request = deps["admin_request"]
    owned_device = deps["owned_device"]
    load_credentials = deps["load_credentials"]
    is_online = deps["is_online"]
    wake = deps["wake"]

    def capable(row, kind="member"):
        minimum = SUBTREE_MIN_COLLECTOR if kind == "subtree" else LOOKUP_MIN_COLLECTOR
        return is_online(row) and str(row.get("collector_version") or "")[:8] >= minimum

    def run_limit(job):
        return SUBTREE_RUN_SECONDS if job.get("kind") == "subtree" else LOOKUP_RUN_SECONDS

    def online_devices():
        return admin_request(
            "nrc_sync_devices?revoked_at=is.null&select=id,owner_id,status,last_seen_at,revoked_at,collector_version"
            "&order=last_seen_at.desc&limit=300"
        ) or []

    @bp.route("/lookup/request", methods=["POST", "OPTIONS"])
    def lookup_request():
        if request.method == "OPTIONS":
            return "", 204
        try:
            user = user_from_request()
            body = request.get_json(silent=True) or {}
            kind = "subtree" if body.get("kind") == "subtree" else "member"
            name = str(body.get("name", "")).strip()
            target_user_id = "".join(ch for ch in str(body.get("userId", "")) if ch.isdigit())
            target_rank_cd = "".join(ch for ch in str(body.get("rankCd", "")) if ch.isdigit())[:3]
            if kind == "subtree":
                if not target_user_id or len(target_user_id) > 12:
                    return jsonify(ok=False, message="기준 회원번호가 올바르지 않습니다."), 400
                name = (name or target_user_id)[:30]
            elif not name or len(name) > 30:
                return jsonify(ok=False, message="찾을 이름을 1~30자로 입력하세요."), 400
            wanted = str(body.get("sourceAccountId", "")).strip()
            rows = admin_request(
                f"nrc_cloud_credentials?owner_id=eq.{user['id']}&select=source_account_id&order=updated_at.desc"
            ) or []
            accounts = [row["source_account_id"] for row in rows]
            if not accounts:
                return jsonify(ok=False, code="NO_CREDENTIALS",
                               message="공유 PC 수집 승인에 등록된 NRC 계정이 없습니다. 설정 > 수집에서 승인한 뒤 다시 시도하세요."), 400
            if wanted and wanted not in accounts:
                return jsonify(ok=False, code="ACCOUNT_NOT_APPROVED",
                               message=f"NRC 계정 {wanted}은(는) 공유 PC 수집 승인 목록에 없습니다."), 400
            if not any(capable(row, kind) for row in online_devices()):
                if kind == "subtree":
                    return jsonify(ok=False, code="NO_SUBTREE_PC",
                                   message="기준 회원 계보를 가져올 수 있는 수집 PC가 지금 켜져 있지 않습니다. "
                                           "수집 PC의 NRC Sync를 최신 버전(20261213 이상)으로 업데이트하고 켜 둔 뒤 다시 시도하세요."), 409
                return jsonify(ok=False, code="NO_LOOKUP_PC",
                               message="회원 찾기를 처리할 수 있는 수집 PC(최신 버전)가 지금 켜져 있지 않습니다."), 409
            try:
                # 서버가 만든 자동 갱신 작업(background)은 사람이 요청할 수 있는 수에서 뺀다.
                active = admin_request(
                    f"nrc_lookup_jobs?owner_id=eq.{user['id']}&status=in.(QUEUED,RUNNING)&background=is.false&select=id,created_at"
                ) or []
            except Exception:
                active = admin_request(
                    f"nrc_lookup_jobs?owner_id=eq.{user['id']}&status=in.(QUEUED,RUNNING)&select=id,created_at"
                ) or []
            live = [row for row in active if age_seconds(row["created_at"]) < LOOKUP_QUEUE_SECONDS + SUBTREE_RUN_SECONDS]
            if len(live) >= LOOKUP_MAX_ACTIVE:
                return jsonify(ok=False, message="진행 중인 찾기 요청이 너무 많습니다. 잠시 후 다시 시도하세요."), 429
            values = {
                "owner_id": user["id"], "name": name, "source_account_id": wanted or accounts[0],
                "pay_date": str(body.get("payDate", "")).strip() or None,
            }
            if kind == "subtree":
                # 기존 찾기 요청은 새 열 없이 넣어 SQL(20261213070000) 적용 전에도 그대로 동작하게 한다.
                values.update(kind="subtree", target_user_id=target_user_id, target_rank_cd=target_rank_cd or None)
            created = admin_request("nrc_lookup_jobs", "POST", values, "return=representation") or []
            wake()
            return jsonify(ok=True, id=created[0]["id"])
        except PermissionError as exc:
            return jsonify(ok=False, message=str(exc)), auth_status(exc)
        except Exception as exc:
            return jsonify(ok=False, message=str(exc)), 500

    @bp.route("/lookup/status", methods=["GET", "OPTIONS"])
    def lookup_status():
        if request.method == "OPTIONS":
            return "", 204
        try:
            user = user_from_request()
            job_id = str(uuid.UUID(str(request.args.get("id", ""))))
            rows = admin_request(f"nrc_lookup_jobs?id=eq.{job_id}&owner_id=eq.{user['id']}&select=*") or []
            if not rows:
                return jsonify(ok=False, message="찾기 요청을 찾을 수 없습니다."), 404
            job = rows[0]
            status = job["status"]
            error = job.get("error")
            timed_out = None
            if status == "QUEUED" and age_seconds(job["created_at"]) > LOOKUP_QUEUE_SECONDS:
                timed_out = "수집 PC가 요청을 받아 가지 않았습니다. 켜져 있는 최신 버전 NRC Sync가 없을 수 있습니다."
            elif status == "RUNNING" and age_seconds(job.get("claimed_at") or job["created_at"]) > run_limit(job):
                timed_out = "수집 PC가 시간 안에 결과를 돌려주지 않았습니다."
            if timed_out:
                admin_request(f"nrc_lookup_jobs?id=eq.{job_id}&status=eq.{status}", "PATCH",
                              {"status": "ERROR", "error": timed_out, "completed_at": now_iso()}, "return=minimal")
                status, error = "ERROR", timed_out
            if status == "DONE":
                return jsonify(ok=True, status="DONE", result=job.get("result") or {})
            if status == "ERROR":
                return jsonify(ok=True, status="ERROR", message=error or "NRC에서 회원을 찾지 못했습니다.")
            return jsonify(ok=True, status=status)
        except PermissionError as exc:
            return jsonify(ok=False, message=str(exc)), auth_status(exc)
        except ValueError:
            return jsonify(ok=False, message="찾기 요청 번호가 올바르지 않습니다."), 400
        except Exception as exc:
            return jsonify(ok=False, message=str(exc)), 500

    @bp.route("/worker/lookup/claim", methods=["POST", "OPTIONS"])
    def worker_lookup_claim():
        if request.method == "OPTIONS":
            return "", 204
        try:
            user = user_from_request()
            body = request.get_json(silent=True) or {}
            device_id = str(uuid.UUID(str(body.get("deviceId", ""))))
            owned_device(user["id"], device_id)
            version = str(body.get("collectorVersion") or "")[:8]
            if version < LOOKUP_MIN_COLLECTOR:
                return jsonify(ok=True, job=None)
            cutoff = (datetime.now(timezone.utc) - timedelta(seconds=LOOKUP_QUEUE_SECONDS)).isoformat()
            bg_cutoff = (datetime.now(timezone.utc) - timedelta(seconds=BACKGROUND_QUEUE_SECONDS)).isoformat()
            try:
                # 사람이 기다리는 찾기를 먼저, 그다음 자동 갱신(background) 작업. 같은 계정 작업이 이어지면 PC가 로그인을 재사용한다.
                queued = admin_request(
                    "nrc_lookup_jobs?status=eq.QUEUED"
                    f"&or=(created_at.gte.{quote(cutoff, safe='')},and(background.is.true,created_at.gte.{quote(bg_cutoff, safe='')}))"
                    "&select=*&order=background.asc,created_at&limit=8"
                ) or []
            except Exception:
                # background 열이 아직 없는 DB(20261213090000 적용 전)
                queued = admin_request(
                    f"nrc_lookup_jobs?status=eq.QUEUED&created_at=gte.{quote(cutoff, safe='')}&select=*&order=created_at&limit=5"
                ) or []
            for job in queued:
                kind = job.get("kind") or "member"
                # 기준 회원 계보는 새 수집기만 처리한다(옛 수집기는 이름 찾기로 잘못 실행한다).
                if kind == "subtree" and version < SUBTREE_MIN_COLLECTOR:
                    continue
                # 요청자 본인 PC가 켜져 있으면 처음 몇 초는 그 PC에 양보한다.
                if job["owner_id"] != user["id"] and age_seconds(job["created_at"]) < LOOKUP_OWN_PC_FIRST_SECONDS:
                    if any(row["owner_id"] == job["owner_id"] and capable(row, kind) for row in online_devices()):
                        continue
                # 조건부 갱신: 동시에 여러 PC가 집어도 한 곳만 성공한다.
                taken = admin_request(
                    f"nrc_lookup_jobs?id=eq.{job['id']}&status=eq.QUEUED", "PATCH",
                    {"status": "RUNNING", "device_id": device_id, "claimed_at": now_iso()}, "return=representation",
                ) or []
                if not taken:
                    continue
                try:
                    credentials = load_credentials(job["owner_id"], job["source_account_id"])
                except Exception as exc:
                    admin_request(f"nrc_lookup_jobs?id=eq.{job['id']}", "PATCH",
                                  {"status": "ERROR", "error": f"공유 수집 승인정보 확인 실패: {exc}"[:500],
                                   "completed_at": now_iso()}, "return=minimal")
                    continue
                payload = {"id": job["id"], "name": job["name"], "payDate": job.get("pay_date"),
                           "sourceAccountId": job["source_account_id"], "credentials": credentials}
                if kind == "subtree":
                    payload.update(kind="subtree", userId=job.get("target_user_id"), rankCd=job.get("target_rank_cd"))
                return jsonify(ok=True, job=payload)
            return jsonify(ok=True, job=None)
        except PermissionError as exc:
            return jsonify(ok=False, message=str(exc)), auth_status(exc)
        except (ValueError, TypeError):
            return jsonify(ok=False, message="PC 정보가 올바르지 않습니다."), 400
        except Exception as exc:
            return jsonify(ok=False, message=str(exc)), 500

    @bp.route("/worker/lookup/complete", methods=["POST", "OPTIONS"])
    def worker_lookup_complete():
        if request.method == "OPTIONS":
            return "", 204
        try:
            user = user_from_request()
            body = request.get_json(silent=True) or {}
            device_id = str(uuid.UUID(str(body.get("deviceId", ""))))
            owned_device(user["id"], device_id)
            job_id = str(uuid.UUID(str(body.get("jobId", ""))))
            error = str(body.get("error") or "").strip()
            values = {"completed_at": now_iso()}
            if error:
                values.update(status="ERROR", error=error[:500])
            else:
                values.update(status="DONE", result=body.get("result") or {}, error=None)
            # 집어간 그 PC의 아직 RUNNING인 작업만 반영한다.
            done = admin_request(f"nrc_lookup_jobs?id=eq.{job_id}&status=eq.RUNNING&device_id=eq.{device_id}", "PATCH",
                                 values, "return=representation") or []
            if not done:
                raise PermissionError("찾기 작업이 이미 끝났거나 이 PC의 작업이 아닙니다.")
            if not error and (done[0].get("kind") == "subtree"):
                # 사람별 계보도를 서버에 보관한다(다른 PC·폰에서도 보이고 매일 자동 갱신 대상이 된다).
                try:
                    row = subtree_view_row(done[0], body.get("result") or {})
                    if row:
                        admin_request("nrc_subtree_views?on_conflict=owner_id,source_account_id,root_id", "POST", row,
                                      "resolution=merge-duplicates,return=minimal")
                except Exception:
                    pass  # 표가 아직 없으면(SQL 적용 전) 결과는 작업 표에만 남는다.
            return jsonify(ok=True)
        except PermissionError as exc:
            return jsonify(ok=False, message=str(exc)), auth_status(exc)
        except (ValueError, TypeError):
            return jsonify(ok=False, message="요청이 올바르지 않습니다."), 400
        except Exception as exc:
            return jsonify(ok=False, message=str(exc)), 500

    return bp
