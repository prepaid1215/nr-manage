import assert from "node:assert/strict";
import { topUp, simulate, compareScenarios, newNode, PRESETS, scenarioTarget, sampleTree, findNode, renumber, nextId, newBusiness } from "../js/allowance-sim-logic.js";

// 부족 NV 채우기: ROUNDUP(부족/0.81, -3), 최소 1만 원, 남는 NV는 그대로
assert.deepEqual(topUp(0), { won: 0, nv: 0 });
assert.deepEqual(topUp(-5), { won: 0, nv: 0 });
assert.equal(topUp(1).won, 10000);
assert.equal(topUp(810000).won, 1000000);
assert.equal(topUp(800000).won, 988000); // 800000/0.81 = 987,654.3 → 988,000
assert.equal(topUp(800000).nv, Math.round(988000 * 0.81));

assert.equal(scenarioTarget({ key: "none" }), null);
assert.deepEqual(scenarioTarget({ key: "p160" }), { major: 1600000, minor: 1600000 });
assert.deepEqual(scenarioTarget({ key: "custom", major: 5, minor: 3 }), { major: 5, minor: 3 });
assert.equal(PRESETS.find((p) => p.key === "half").minor, 1500000);

// 시나리오 없이: 하위 합계가 위로 올라간다
{
  const root = newNode({ id: "r", rank: "GD", certified: "GD", ownNv: 0, legs: [[newNode({ id: "a", rank: "회원", ownNv: 300000 })], [newNode({ id: "b", rank: "회원", ownNv: 100000 })]] });
  const { byId, totals } = simulate(root);
  const r = byId.get("r");
  assert.equal(r.majorNv, 300000);
  assert.equal(r.minorNv, 100000);
  assert.equal(r.total, 400000);
  assert.equal(r.costWon, 0);
  assert.equal(r.sales, 5000); // 소실적 10만 NV: 3만 NV 이상 5% 구간
  assert.equal(totals.costWon, 0);
}

// 80/80 마감: 큰 쪽·작은 쪽을 각각 목표까지 채운다
{
  const root = newNode({ id: "r", rank: "GD", certified: "GD", ownNv: 0, scenario: { key: "p80" }, legs: [[newNode({ id: "a", rank: "회원", ownNv: 500000 })], [newNode({ id: "b", rank: "회원", ownNv: 100000 })]] });
  const r = simulate(root).byId.get("r");
  assert.equal(r.majorNv >= 800000, true);
  assert.equal(r.minorNv >= 800000, true);
  assert.equal(r.cost[0], topUp(300000).won);
  assert.equal(r.cost[1], topUp(700000).won);
  assert.equal(r.costWon, topUp(300000).won + topUp(700000).won);
  // GD 소실적 80만 NV → 800,000 이상 구간 10%
  assert.equal(r.sales, Math.floor((r.minorNv * 10) / 100));
  assert.equal(r.net, r.allowance - r.costWon);
}

// 마감한 하위 박스의 채움은 상위 라인에 합산된다
{
  const child = newNode({ id: "c", rank: "GD", certified: "GD", ownNv: 0, scenario: { key: "p80" } });
  const root = newNode({ id: "r", rank: "GD", certified: "GD", ownNv: 0, legs: [[child], []] });
  const { byId } = simulate(root);
  assert.equal(byId.get("c").total >= 1600000, true);
  assert.equal(byId.get("r").majorNv, byId.get("c").total);
}

// 비교표: 프리셋마다 비용이 커지고, 마감 없음은 비용 0
{
  const root = sampleTree();
  const rows = compareScenarios(root, "v1");
  assert.equal(rows.length, PRESETS.length + 1);
  assert.equal(rows[0].node.costWon, 0);
  const costs = rows.filter((r) => ["p80", "p160", "p300"].includes(r.key)).map((r) => r.node.costWon);
  assert.deepEqual([...costs].sort((a, b) => a - b), costs);
  assert.equal(findNode(root, "v1").scenario.key, "none"); // 비교가 원본을 바꾸지 않는다
}
// 번호 정리: v1부터 순서대로, 다음 번호는 비어 있는 가장 큰 번호 + 1
{
  const root = newNode({ id: "x", legs: [[newNode({ id: "zzz" })], [newNode({ id: "zzz" })]] });
  renumber(root);
  const ids = [];
  const walkIds = (n) => { ids.push(n.id); n.legs.forEach((l) => l.forEach(walkIds)); };
  walkIds(root);
  assert.deepEqual(ids, ["v1", "v2", "v3"]);
  assert.equal(nextId(root), "v4");
}
{
  const root = sampleTree();
  const biz = newBusiness(root, "홍길동");
  assert.equal(biz.name, "홍길동 본");
  assert.equal(biz.legs[0][0].name, "홍길동 서브1");
  assert.equal(biz.legs[1][0].name, "홍길동 서브2");
  assert.equal(new Set([biz.id, biz.legs[0][0].id, biz.legs[1][0].id]).size, 3);
  root.legs[0].push(biz);
  assert.equal(nextId(root), `v${Number(biz.legs[1][0].id.slice(1)) + 1}`);
}
console.log("allowance-sim ok");
