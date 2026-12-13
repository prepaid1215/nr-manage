import assert from "node:assert/strict";
import { upsertView, pickableMembers, savedViewsKey } from "../js/subtree-view.js";
import { runQueuedLookup } from "../js/lookup-queue.js";
import { buildPerformanceModel } from "../js/performance-calculator.js";
import { boxTreeHtml } from "../js/box-tree.js";

// 같은 기준은 최신 결과로 바뀌고 앞으로 오며, 5개까지만 남는다.
const v = (id, n = 0) => ({ rootId: id, n });
let list = [];
for (const id of ["1", "2", "3", "4", "5"]) list = upsertView(list, v(id));
assert.deepEqual(list.map((x) => x.rootId), ["5", "4", "3", "2", "1"]);
list = upsertView(list, v("3", 9));
assert.deepEqual(list.map((x) => x.rootId), ["3", "5", "4", "2", "1"]);
assert.equal(list[0].n, 9);
list = upsertView(list, v("6"), 5);
assert.deepEqual(list.map((x) => x.rootId), ["6", "3", "5", "4", "2"], "keep 개수만 남김");
let many = [];
for (let i = 0; i < 40; i++) many = upsertView(many, v(String(i)));
assert.equal(many.length, 30, "기본 30개까지 보관");
assert.equal(savedViewsKey("abc"), "nrc.subtree.views.abc");

// 회원번호가 있는 코드만 고를 수 있다.
assert.deepEqual(
  pickableMembers({ members: [{ userId: "928695", userName: "김문경" }, { userId: "", userName: "없음" }, { userName: "번호없음" }] }).map((m) => m.userId),
  ["928695"],
);
assert.deepEqual(pickableMembers(null), []);

// 수집기가 돌려준 기준 계보가 기존 박스 계보도로 그려진다(기준 회원이 맨 위, 매출 없는 사람도 박스는 나온다).
const result = {
  rstLst: [
    { userId: "928695", userName: "김문경", ppId: "913196", rankName: "회원", abPos: 0 },
    { userId: "940001", userName: "아래A", ppId: "928695", rankName: "회원", abPos: 1 },
    { userId: "940002", userName: "아래B", ppId: "928695", rankName: "회원", abPos: 2 },
  ],
  members: [{ userId: "928695", maxPv: 1000, minPv: 500, ordPv: 100 }],
};
const model = buildPerformanceModel(result);
const html = boxTreeHtml({ byId: model.byId, children: model.children }, "928695", { depth: 10, hideDate: true, showLines: true, edgeTotals: true });
for (const name of ["김문경", "아래A", "아래B"]) assert.ok(html.includes(name), name);
assert.ok(html.includes('data-member="940001"'));

// 새 수집기가 없으면(NO_SUBTREE_PC) 되돌아갈 곳 없이 서버 안내 문구 그대로 실패한다.
const noPc = Object.assign(new Error("수집 PC의 NRC Sync를 최신 버전으로 업데이트하세요."), { code: "NO_SUBTREE_PC" });
await assert.rejects(
  runQueuedLookup({ request: async () => { throw noPc; }, status: async () => ({}), sleep: async () => {} }),
  /최신 버전으로 업데이트/,
);

console.log("Subtree view tests passed.");
{
  const { mergeViews } = await import("../js/subtree-view.js");
  const a = [{ rootId: "1", fetchedAt: "2026-12-13T01:00:00Z", tag: "local" }, { rootId: "2", fetchedAt: "2026-12-12T00:00:00Z" }];
  const b = [{ rootId: "1", fetchedAt: "2026-12-14T01:00:00Z", tag: "server" }, { rootId: "3", fetchedAt: "2026-12-11T00:00:00Z" }];
  const merged = mergeViews(a, b);
  assert.deepEqual(merged.map((v) => v.rootId), ["1", "2", "3"]);
  assert.equal(merged[0].tag, "server", "같은 사람은 더 최근 것");
  assert.equal(mergeViews(a, b, 2).length, 2);
  console.log("Merge views tests passed.");
}
