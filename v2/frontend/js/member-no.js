// 회원번호 화면 표시: NRC 화면처럼 앞자리를 *로 가린다(2893496 → *893496).
// 저장·조회·data- 속성·CSV에는 원래 번호를 그대로 쓰고, 화면에 보이는 글자만 이 함수로 바꾼다.
// 검색은 sameNo/noQuery로 *893496 · 893496 · 2893496 어느 쪽으로 입력해도 찾는다.

export function maskNo(value) {
  if (value === null || value === undefined) return "";
  const text = String(value).trim();
  const digits = text.replace(/^\*/, "");
  if (!/^\d{7,}$/.test(digits)) return text; // 짧은 번호·글자(예: "-", "코드 없음")는 그대로
  return `*${digits.slice(1)}`;
}

// 검색어를 번호 비교용으로: 앞의 * 를 떼고 숫자만. 숫자가 아니면 null.
export function noQuery(text) {
  const digits = String(text || "").trim().replace(/^\*/, "");
  return /^\d{4,}$/.test(digits) ? digits : null;
}

// 입력한 번호(*893496 / 893496 / 2893496)가 이 회원번호를 가리키는지: 같거나, 가린 표시의 끝자리와 같으면 참.
export function sameNo(code, text) {
  const q = noQuery(text);
  if (!q) return false;
  const full = String(code || "");
  return full === q || (q.length >= 6 && full.length === q.length + 1 && full.endsWith(q));
}
