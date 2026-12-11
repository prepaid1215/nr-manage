import assert from "node:assert/strict";
import { plan396SmsUrl, smsUrl } from "../js/sms.js";

const androidDraft = plan396SmsUrl("010-0000-0001", "Android", 5);
const iosDraft = plan396SmsUrl("010 0000 0001", "iPhone", 5);
const desktopModeIpadDraft = plan396SmsUrl("01000000001", "Macintosh", 5);

assert.match(androidDraft, /^sms:01000000001\?body=/);
assert.match(iosDraft, /^sms:01000000001&body=/);
assert.equal(desktopModeIpadDraft, iosDraft);
assert.equal(plan396SmsUrl("+82 10.0000.0001", "Android", 5), androidDraft);
assert.equal(plan396SmsUrl("０１０－００００－０００１", "Android", 5), androidDraft);

const body = decodeURIComponent(androidDraft.split("body=")[1]);
assert.ok(body.startsWith("안녕하세요. 앤텔레콤입니다.\n"));
assert.match(body, /선불 396 10\.3GB/);
assert.match(body, /30일 39,600원/);
assert.equal(plan396SmsUrl("", "Android", 5), "");
assert.equal(plan396SmsUrl("010-0000-0001,010-0000-0002", "Android", 5), "");
assert.equal(smsUrl("01000000001", "충전 안내\n입금 계좌", "Android", 5),
  "sms:01000000001?body=" + encodeURIComponent("충전 안내\n입금 계좌"));

console.log("SMS draft tests passed");
