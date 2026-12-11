"""Send one aggregate D-3 recharge reminder per device and KST date."""

import hmac
import json
import os
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit

import requests
from flask import Blueprint, current_app, jsonify, request


def allowed_endpoint(endpoint):
    try:
        parsed = urlsplit(endpoint)
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and re.fullmatch(r"fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com", parsed.netloc)
        and parsed.path.startswith("/")
        and not parsed.fragment
    )


def create_recharge_push_blueprint(admin_request, user_from_request=None):
    blueprint = Blueprint("recharge_push", __name__)

    @blueprint.get("/recharge-push/key")
    def public_key():
        key = os.getenv("RECHARGE_VAPID_PUBLIC_KEY")
        if not key or not os.getenv("RECHARGE_VAPID_PRIVATE_KEY") or not os.getenv("RECHARGE_PUSH_CRON_SECRET") or not os.getenv("RECHARGE_VAPID_SUBJECT"):
            return jsonify(error="푸시 발송 설정이 필요합니다."), 503
        return jsonify(publicKey=key)

    @blueprint.post("/recharge-push/send")
    def send():
        secret = os.getenv("RECHARGE_PUSH_CRON_SECRET", "")
        if not secret or not hmac.compare_digest(request.headers.get("Authorization", "").encode(), f"Bearer {secret}".encode()):
            return "", 401

        return dispatch()

    @blueprint.post("/recharge-push/test-device")
    def test_device():
        if not user_from_request or not os.getenv("RECHARGE_VAPID_PRIVATE_KEY") or not os.getenv("RECHARGE_VAPID_SUBJECT"):
            return jsonify(error="푸시 발송 설정이 필요합니다."), 503
        try:
            user = user_from_request()
        except PermissionError:
            return jsonify(error="앱에 다시 로그인해 주세요."), 401
        payload = request.get_json(silent=True) or {}
        endpoint = payload.get("endpoint") if isinstance(payload, dict) else None
        if not isinstance(endpoint, str) or len(endpoint) > 4096 or not allowed_endpoint(endpoint):
            return jsonify(error="이 기기의 푸시를 먼저 켜 주세요."), 400
        device_filter = {"endpoint": "eq." + endpoint, "owner_id": "eq." + user["id"]}
        now = datetime.now(timezone.utc)
        retry_before = (now - timedelta(seconds=20)).isoformat()
        claim_filter = {
            **device_filter,
            "or": f"(last_test_at.is.null,last_test_at.lte.{retry_before})",
            "select": "endpoint,p256dh,auth_secret",
        }
        try:
            devices = admin_request(
                "recharge_push_devices?" + urlencode(claim_filter),
                "PATCH",
                {"last_test_at": now.isoformat()},
                prefer="return=representation",
            )
            if not devices:
                registered = admin_request(
                    "recharge_push_devices?" + urlencode({**device_filter, "select": "endpoint"})
                )
                if registered:
                    return jsonify(error="20초 뒤에 테스트 푸시를 다시 눌러 주세요."), 429
                return jsonify(error="이 기기의 푸시를 먼저 켜고 설정을 저장해 주세요."), 409
            sent, expired = deliver(devices[0], {"test": True, "date": now.isoformat()})
            if expired:
                admin_request("recharge_push_devices?" + urlencode(device_filter), "DELETE")
                return jsonify(error="기기 등록이 만료됐습니다. 푸시를 끈 뒤 다시 켜 주세요."), 409
            return jsonify(sent=int(sent), failures=int(not sent))
        except (RuntimeError, requests.RequestException):
            return jsonify(error="푸시 서버에서 기기 등록을 확인하지 못했습니다."), 503

    def dispatch():
        sent = failures = 0
        for device in admin_request("rpc/claim_recharge_push_devices", "POST", {}):
            endpoint = device["endpoint"]
            query = "recharge_push_devices?" + urlencode({"endpoint": "eq." + endpoint})
            if not allowed_endpoint(endpoint):
                admin_request(query, "DELETE")
                continue
            notification = {"count": device["due_count"], "date": device["send_on"], "days": device["due_days"]}
            delivered, expired = deliver(device, notification)
            if expired:
                admin_request(query, "DELETE")
            elif delivered:
                admin_request(query, "PATCH", {"last_sent_on": device["send_on"], "lease_until": None})
                sent += 1
            else:
                failures += 1
        return jsonify(sent=sent, failures=failures)

    def deliver(device, notification):
        from pywebpush import WebPushException, webpush
        from py_vapid import Vapid, VapidException

        try:
            subject = os.environ["RECHARGE_VAPID_SUBJECT"]
            contact = urlsplit(subject)
            https_contact = contact.scheme == "https" and bool(contact.hostname)
            if not https_contact and contact.scheme != "mailto":
                raise ValueError("Invalid VAPID contact URI")
            key = Vapid.from_raw(os.environ["RECHARGE_VAPID_PRIVATE_KEY"].encode("ascii"))
            # RFC 8292 allows an HTTPS contact URI. py_vapid defaults to mailto only.
            key.conf["no-strict"] = https_contact
            webpush(
                subscription_info={
                    "endpoint": device["endpoint"],
                    "keys": {"p256dh": device["p256dh"], "auth": device["auth_secret"]},
                },
                data=json.dumps(notification),
                vapid_private_key=key,
                vapid_claims={"sub": subject},
                ttl=60 if notification.get("test") else 3600,
                timeout=8,
                requests_session=_no_redirect_session(),
            )
            return True, False
        except WebPushException as error:
            status = error.response.status_code if error.response is not None else None
            current_app.logger.warning("Recharge push rejected by provider (HTTP %s)", status)
            return False, status in (404, 410)
        except (ValueError, KeyError, OSError, requests.RequestException, VapidException) as error:
            current_app.logger.warning("Recharge push failed before confirmation (%s)", type(error).__name__)
            return False, False

    return blueprint


def _no_redirect_session():
    class NoRedirectSession(requests.Session):
        def request(self, *args, **kwargs):
            kwargs["allow_redirects"] = False
            response = super().request(*args, **kwargs)
            if response.is_redirect:
                raise requests.RequestException("Unexpected push endpoint redirect")
            return response

    return NoRedirectSession()
