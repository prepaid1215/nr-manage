export function smsUrl(phone, body, agent = navigator.userAgent, touchPoints = navigator.maxTouchPoints) {
  const isiOS = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1);
  return `sms:${encodeURIComponent(phone)}${isiOS ? "&" : "?"}body=${encodeURIComponent(body)}`;
}

export const defaultPlan396Message = [
  "안녕하세요. 앤텔레콤입니다.",
  "",
  "데이터가 더 필요하시면 선불 396 10.3GB 요금제를 안내해 드립니다.",
  "기본료는 30일 39,600원이며, 데이터 10.3GB를 다 쓰면 최대 3Mbps로 계속 이용할 수 있습니다.",
  "",
  "요금제나 변경 가능 여부가 궁금하시면 이 문자에 답장해 주세요. 감사합니다.",
].join("\n");

export function plan396SmsUrl(activationPhone, body = defaultPlan396Message, agent, touchPoints) {
  const recipient = String(activationPhone ?? "").normalize("NFKC").replace(/[\s().\-\u200B-\u200F]/g, "")
    .replace(/^\+82(?=0?1)/, "").replace(/^(?=1[016789]\d{7,8}$)/, "0");
  if (!/^01[016789]\d{7,8}$/.test(recipient)) return "";
  return smsUrl(recipient, body, agent, touchPoints);
}
