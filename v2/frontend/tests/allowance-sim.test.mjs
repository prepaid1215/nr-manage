import assert from "node:assert/strict";
import { topUp, simulate, compareScenarios, newNode, PRESETS, scenarioTarget, sampleTree, findNode, renumber, nextId, migrate, buildGroup, place, canPlace, removeNode } from "../js/allowance-sim-logic.js";

assert.deepEqual(topUp(0), { won: 0, nv: 0 });
assert.equal(topUp(1).won, 10000);
assert.equal(topUp(800000).won, 988000);
assert.equal(topUp(800000).nv, Math.round(988000 * 0.81));
assert.equal(scenarioTarget({ key: "none" }), null);
assert.deepEqual(scenarioTarget({ key: "p160" }), { major: 1600000, minor: 1600000 });
assert.equal(PRESETS.find((p) => p.key === "half").minor, 1500000);

// 사업자를 놓으면 본 + 서브1·서브2(본 아래 두 라인), 회원은 본 하나
{
  const root = newNode({ id: "v1", name: "나", label: "본" });
  const biz = place(root, "v1", 0, "biz", "홍길동");
  assert.equal(biz.label, "본");
  assert.deepEqual(biz.legs.map((l) => l[0].label), ["서브1", "서브2"]);
  assert.equal(new Set([biz.id, biz.legs[0][0].id, biz.legs[1][0].id]).size, 3);
  assert.equal(new Set([biz.group, biz.legs[0][0].group, biz.legs[1][0].group]).size, 1);
  const member = place(root, "v1", 1, "member", "철수", "회원");
  assert.equal(member.legs[0].length + member.legs[1].length, 0);
  assert.equal(member.rank, "회원");
  // 라인당 하나만
  assert.equal(canPlace(root, 0), false);
  assert.equal(place(root, "v1", 0, "member", "또"), null);
  assert.equal(canPlace(biz.legs[0][0], 0), true);
}

// 마감 없음: 하위 합계가 대·소가 된다
{
  const root = newNode({ id: "r", rank: "GD", ownNv: 0, legs: [[newNode({ id: "a", rank: "회원", ownNv: 300000 })], [newNode({ id: "b", rank: "회원", ownNv: 100000 })]] });
  const r = simulate(root).byId.get("r");
  assert.equal(r.majorNv, 300000);
  assert.equal(r.minorNv, 100000);
  assert.equal(r.total, 400000);
  assert.equal(r.costWon, 0);
  assert.equal(r.sales, 5000);
}

// 80/80 마감
{
  const root = newNode({ id: "r", rank: "GD", scenario: { key: "p80" }, legs: [[newNode({ id: "a", rank: "회원", ownNv: 500000 })], [newNode({ id: "b", rank: "회원", ownNv: 100000 })]] });
  const r = simulate(root).byId.get("r");
  assert.equal(r.majorNv >= 800000 && r.minorNv >= 800000, true);
  assert.equal(r.costWon, topUp(300000).won + topUp(700000).won);
  assert.equal(r.sales, Math.floor((r.minorNv * 10) / 100));
  assert.equal(r.net, r.allowance - r.costWon);
}

// 마감한 서브 코드의 채움은 본 코드 라인에 합산된다
{
  const root = buildGroup(newNode({ id: "v0" }), "biz", "나", "GD");
  const sub1 = root.legs[0][0];
  sub1.scenario = { key: "p80" };
  const { byId } = simulate(root);
  assert.equal(byId.get(sub1.id).total >= 1600000, true);
  assert.equal(byId.get(root.id).majorNv, byId.get(sub1.id).total);
}

// 비교표: 원본을 바꾸지 않고, 프리셋이 커질수록 비용이 커진다
{
  const root = sampleTree();
  const rows = compareScenarios(root, "v1");
  assert.equal(rows.length, PRESETS.length + 1);
  assert.equal(rows[0].node.costWon, 0);
  const costs = rows.filter((r) => ["p80", "p160", "p300"].includes(r.key)).map((r) => r.node.costWon);
  assert.deepEqual([...costs].sort((a, b) => a - b), costs);
  assert.equal(findNode(root, "v1").scenario.key, "none");
  assert.equal(root.label, "본");
  assert.equal(findNode(root, "v2").label, "서브1");
}

// 삭제: 루트는 못 지우고, 지우면 아래도 함께 사라진다
{
  const root = sampleTree();
  assert.equal(removeNode(root, "v1"), false);
  const before = [];
  const count = () => { let n = 0; const w = (x) => { n += 1; x.legs.forEach((l) => l.forEach(w)); }; w(root); return n; };
  const total = count();
  assert.equal(removeNode(root, "v2"), true);
  assert.equal(count() < total - 1, true);
}

// 번호 정리, 저장 형식 변환(라인당 하나)
{
  const root = newNode({ id: "x", legs: [[newNode({ id: "zzz" })], [newNode({ id: "zzz" })]] });
  renumber(root);
  assert.equal(nextId(root), "v4");
  const old = migrate({ id: "v1", name: "옛", rank: "RD", ownNv: 5, legs: [[{ id: "v2", name: "c", rank: "회원", ownNv: 1, legs: [[], []] }, { id: "v3", name: "d", rank: "회원", ownNv: 1, legs: [[], []] }], []] });
  assert.equal(old.rank, "RD");
  assert.equal(old.label, "본");
  assert.equal(old.legs[0].length, 1);
  assert.equal(old.legs.length, 2);
}
console.log("allowance-sim ok");
