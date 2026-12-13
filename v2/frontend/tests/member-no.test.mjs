import assert from "node:assert/strict";
import { maskNo, sameNo, noQuery } from "../js/member-no.js";
import { matchPeople } from "../js/records-logic.js";

assert.equal(maskNo("2893496"), "*893496");
assert.equal(maskNo(2893496), "*893496");
assert.equal(maskNo("*893496"), "*893496", "이미 가린 번호는 그대로");
assert.equal(maskNo("-"), "-");
assert.equal(maskNo(""), "");
assert.equal(maskNo(null), "");
assert.equal(maskNo("12345"), "12345", "짧은 번호는 가리지 않음");
assert.equal(maskNo("회원번호 없음"), "회원번호 없음");
assert.equal(noQuery("*893496"), "893496");
assert.equal(noQuery("홍길동"), null);
assert.ok(sameNo("2893496", "*893496"));
assert.ok(sameNo("2893496", "893496"));
assert.ok(sameNo("2893496", "2893496"));
assert.ok(!sameNo("2893496", "*893497"));
const ppl = [{ code: "2893496", name: "홍길동" }, { code: "2926186", name: "고길형" }];
assert.deepEqual(matchPeople(ppl, "*893496").map((p) => p.code), ["2893496"], "가린 번호로 찾기");
assert.deepEqual(matchPeople(ppl, "고길형 (*926186)").map((p) => p.code), ["2926186"], "목록 값(가린 번호)으로 찾기");
assert.deepEqual(matchPeople(ppl, "2926186").map((p) => p.code), ["2926186"]);
console.log("Member number tests passed.");
import { subtreeGroups } from "../js/records-logic.js";
const rst = [
  { userId: "2926186", userName: "고길형", ppId: "", rankName: "GD" },
  { userId: "2926187", userName: "고길형", ppId: "2926186" },
  { userId: "2926188", userName: "고길형", ppId: "2926186" },
  { userId: "3000010", userName: "가나다", ppId: "2926187", rankName: "RD", rankCd: "40" },
  { userId: "3000011", userName: "가나다", ppId: "3000010" },
  { userId: "3000012", userName: "가나다", ppId: "3000010" },
  { userId: "3100000", userName: "단독이", ppId: "2926188" },
];
const g = subtreeGroups(rst);
assert.deepEqual(g.map((x) => [x.code, x.depth, x.codes.map((c) => c.role).join("/")]), [
  ["2926186", 0, "본/서브1/서브2"],
  ["3100000", 2, "단독"],
  ["3000010", 2, "본/서브1/서브2"],
].sort((a, b) => a[1] - b[1] || (a[0] === "3000010" ? -1 : 1)));
assert.equal(g.find((x) => x.code === "3000010").rankName, "RD");
console.log("Subtree group tests passed.");
import { splitNames, resolveNames } from "../js/records-logic.js";
assert.deepEqual(splitNames("김일일, 주이이\n감삼삼;김일일,, 박사사 "), ["김일일", "주이이", "감삼삼", "박사사"]);
{
  const people = [{ code: "2000000", name: "김일일" }, { code: "2000010", name: "주이이" }, { code: "2000020", name: "동명" }, { code: "2000030", name: "동명" }];
  const views = [{ sourceAccountId: "acc", rstLst: rst }];
  const r = resolveNames(["김일일", "*000010", "동명", "가나다", "단독이", "박사사", "고길형"], people, views, new Set(["2926186"]));
  assert.deepEqual(r.inList.map((x) => x.code), ["2000000", "2000010"]);
  assert.deepEqual(r.ambiguous.map((x) => x.name), ["동명"]);
  assert.deepEqual(r.fromViews.map((x) => x.group.code), ["3000010", "3100000"]);
  assert.equal(r.fromViews[0].group.sourceAccountId, "acc");
  assert.deepEqual(r.nrc, ["박사사", "고길형"], "이미 기록 중인 하위 사람은 NRC로");
}
console.log("Resolve names tests passed.");
import { lineChildren } from "../js/records-logic.js";
assert.deepEqual(lineChildren([
  { userId: "314302", userName: "김주하", ppId: "314300" },
  { userId: "727003", userName: "김성범", ppId: "314302", abPos: "2" },
  { userId: "727086", userName: "김종윤", ppId: "314302", abPos: "1", rankName: "GD" },
  { userId: "727087", userName: "김종윤", ppId: "727086" },
], "314302").map((c) => c.name), ["김종윤", "김성범"]);
assert.deepEqual(lineChildren([], "1"), []);
console.log("Line children tests passed.");
