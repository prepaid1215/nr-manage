"""Send one aggregate D-3 recharge reminder per device and KST date."""

import hmac
import json
import os
import re
from urllib.parse import urlencode, urlsplit

import requests
from flask import Blueprint, jsonify, request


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

        return dispatch({})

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
        return dispatch({"target_owner": user["id"], "target_endpoint": endpoint})

    def dispatch(filters):
        from pywebpush import WebPushException, webpush
        from py_vapid import Vapid

        key = Vapid.from_raw(os.environ["RECHARGE_VAPID_PRIVATE_KEY"].encode("ascii"))
        subject = os.environ["RECHARGE_VAPID_SUBJECT"]
        sent = failures = 0
        for device in admin_request("rpc/claim_recharge_push_devices", "POST", filters):
            endpoint = device["endpoint"]
            query = "recharge_push_devices?" + urlencode({"endpoint": "eq." + endpoint})
            if not allowed_endpoint(endpoint):
                admin_request(query, "DELETE")
                continue
            try:
                webpush(
                    subscription_info={
                        "endpoint": endpoint,
                        "keys": {"p256dh": device["p256dh"], "auth": device["auth_secret"]},
                    },
                    data=json.dumps({"count": device["due_count"], "date": device["send_on"], "days": device["due_days"]}),
                    vapid_private_key=key,
                    vapid_claims={"sub": subject},
                    ttl=3600,
                    timeout=8,
                    requests_session=_no_redirect_session(),
                )
            except WebPushException as error:
                if error.response is not None and error.response.status_code in (404, 410):
                    admin_request(query, "DELETE")
                else:
                    failures += 1
                continue
            except (ValueError, OSError, requests.RequestException):
                failures += 1
                continue
            admin_request(query, "PATCH", {"last_sent_on": device["send_on"], "lease_until": None})
            sent += 1
        return jsonify(sent=sent, failures=failures)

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
