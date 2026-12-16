import assert from "node:assert/strict";
import { topUp, simulate, compareScenarios, newPerson, PRESETS, scenarioTarget, sampleTree, findNode, renumber, nextId, migrate } from "../js/allowance-sim-logic.js";

assert.deepEqual(topUp(0), { won: 0, nv: 0 });
assert.equal(topUp(1).won, 10000);
assert.equal(topUp(800000).won, 988000);
assert.equal(topUp(800000).nv, Math.round(988000 * 0.81));
assert.equal(scenarioTarget({ key: "none" }), null);
assert.deepEqual(scenarioTarget({ key: "p160" }), { major: 1600000, minor: 1600000 });
assert.equal(PRESETS.find((p) => p.key === "half").minor, 1500000);

// 사업자는 코드 3개, 회원은 1개
assert.deepEqual(newPerson({ kind: "biz" }).codes.map((c) => c.label), ["본", "서브1", "서브2"]);
assert.equal(newPerson({ kind: "member" }).codes.length, 1);

// 마감 없음: 하위 합계가 본 코드의 대·소가 된다
{
  const root = newPerson({ id: "r", kind: "member", rank: "GD", legs: [[newPerson({ id: "a", ownNv: 300000 })], [newPerson({ id: "b", ownNv: 100000 })]] });
  const r = simulate(root).byId.get("r").codes[0];
  assert.equal(r.majorNv, 300000);
  assert.equal(r.minorNv, 100000);
  assert.equal(r.total, 400000);
  assert.equal(r.costWon, 0);
  assert.equal(r.sales, 5000);
}

// 80/80 마감
{
  const root = newPerson({ id: "r", kind: "member", rank: "GD", legs: [[newPerson({ id: "a", ownNv: 500000 })], [newPerson({ id: "b", ownNv: 100000 })]] });
  root.codes[0].scenario = { key: "p80" };
  const res = simulate(root).byId.get("r");
  const r = res.codes[0];
  assert.equal(r.majorNv >= 800000 && r.minorNv >= 800000, true);
  assert.equal(r.costWon, topUp(300000).won + topUp(700000).won);
  assert.equal(r.sales, Math.floor((r.minorNv * 10) / 100));
  assert.equal(r.net, r.allowance - r.costWon);
  assert.equal(res.costWon, r.costWon);
}

// 사업자: 서브 코드는 각자 마감하고 사람 합계로 위에 합산된다
{
  const biz = newPerson({ id: "r", kind: "biz", rank: "GD" });
  biz.codes[1].scenario = { key: "p80" };
  const res = simulate(biz).byId.get("r");
  assert.equal(res.codes[0].costWon, 0);
  assert.equal(res.codes[1].costWon > 0, true);
  assert.equal(res.total, res.codes[0].total + res.codes[1].total + res.codes[2].total);
  const parent = newPerson({ id: "p", kind: "member", rank: "GD", legs: [[biz], []] });
  assert.equal(simulate(parent).byId.get("p").codes[0].majorNv, res.total);
}

// 비교표: 원본을 바꾸지 않고, 프리셋이 커질수록 비용이 커진다
{
  const root = sampleTree();
  const rows = compareScenarios(root, "v1", 0);
  assert.equal(rows.length, PRESETS.length + 1);
  assert.equal(rows[0].node.costWon, 0);
  const costs = rows.filter((r) => ["p80", "p160", "p300"].includes(r.key)).map((r) => r.node.costWon);
  assert.deepEqual([...costs].sort((a, b) => a - b), costs);
  assert.equal(findNode(root, "v1").codes[0].scenario.key, "none");
}

// 번호 정리, 옛 저장 형식 변환
{
  const root = newPerson({ id: "x", legs: [[newPerson({ id: "zzz" })], [newPerson({ id: "zzz" })]] });
  renumber(root);
  assert.equal(nextId(root), "v4");
  const old = migrate({ id: "v1", name: "옛", rank: "RD", certified: "RD", ownNv: 5, scenario: { key: "p80" }, legs: [[{ id: "v2", name: "c", rank: "회원", certified: "회원", ownNv: 1, legs: [[], []] }], []] });
  assert.equal(old.kind, "member");
  assert.equal(old.codes[0].rank, "RD");
  assert.equal(old.codes[0].scenario.key, "p80");
  assert.equal(old.legs[0][0].codes[0].ownNv, 1);
  assert.equal(old.legs.length, 2);
}
console.log("allowance-sim ok");
