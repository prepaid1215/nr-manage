// 수당 시뮬레이션(관리자 전용): 가상 계보도에 마감 시나리오를 적용해 매출장려금·직급장려금과 투입 매출을 계산한다.
// 계산식은 기존 수당 계산(closing-allowance.js)을 그대로 쓰고, 부족 NV를 채우는 매출은 마감 계산 규칙(1,000원 단위·1,000원=810NV·최소 1만 원)을 따른다.
import { ranks, estimateSales, estimateRank } from "./closing-allowance.js?v=20261212-8";

export const NV_PER_WON = 0.81;
// 프리셋: 대실적·소실적 목표(NV). 80/80 = 대 80만 NV / 소 80만 NV. 하프루비 = RD 승급(합산 소실적 300만 NV)의 절반인 회차당 소실적 150만 NV.
export const PRESETS = [
  { key: "p80", label: "80/80 마감", major: 800000, minor: 800000 },
  { key: "p160", label: "160/160 마감", major: 1600000, minor: 1600000 },
  { key: "p300", label: "300/300 마감", major: 3000000, minor: 3000000 },
  { key: "half", label: "하프루비 마감", major: 1500000, minor: 1500000 },
];
export const SCENARIO_NONE = "none";
export const SCENARIO_CUSTOM = "custom";

// 부족 NV(deficit)를 채우는 매출. 필요 매출 = ROUNDUP(부족NV / 0.81, -3), 최소 10,000원. 1,000원 단위 때문에 남는 NV는 잘라내지 않는다.
export function topUp(deficitNv) {
  if (!(deficitNv > 0)) return { won: 0, nv: 0 };
  const won = Math.max(10000, Math.ceil((deficitNv * 100) / 81 / 1000 - 1e-9) * 1000);
  return { won, nv: Math.round(won * NV_PER_WON) };
}

export function scenarioTarget(scenario) {
  if (!scenario || scenario.key === SCENARIO_NONE) return null;
  if (scenario.key === SCENARIO_CUSTOM) {
    const major = Math.max(0, Number(scenario.major) || 0), minor = Math.max(0, Number(scenario.minor) || 0);
    return major || minor ? { major, minor } : null;
  }
  const preset = PRESETS.find((p) => p.key === scenario.key);
  return preset ? { major: preset.major, minor: preset.minor } : null;
}

export function defaultType(node) {
  return ranks.indexOf(node.certified) > ranks.indexOf(node.rank) ? "keep" : "new";
}

let seq = 0;
export function newNode(fields = {}) {
  seq += 1;
  return {
    id: fields.id || `n${Date.now().toString(36)}${seq}`,
    name: fields.name ?? "새 사람",
    rank: fields.rank ?? "GD",
    certified: fields.certified ?? fields.rank ?? "GD",
    ownNv: fields.ownNv ?? 0,
    type: fields.type ?? "",
    scenario: fields.scenario ?? { key: SCENARIO_NONE },
    legs: fields.legs ?? [[], []],
  };
}

export function walk(node, visit, parent = null, legIndex = -1) {
  visit(node, parent, legIndex);
  node.legs.forEach((leg, i) => leg.forEach((child) => walk(child, visit, node, i)));
}

export function findNode(root, id) {
  let found = null;
  walk(root, (node) => { if (node.id === id) found = node; });
  return found;
}

// overrides: { [id]: scenario } — 저장된 시나리오 대신 쓸 값(비교표용).
export function simulate(root, overrides = {}) {
  const byId = new Map();
  const totals = { allowance: 0, sales: 0, rankBonus: 0, costWon: 0, net: 0, unsupported: 0 };
  const run = (node) => {
    const base = node.legs.map((leg) => leg.reduce((sum, child) => sum + run(child).total, 0));
    const scenario = Object.prototype.hasOwnProperty.call(overrides, node.id) ? overrides[node.id] : node.scenario;
    const target = scenarioTarget(scenario);
    const add = [0, 0], cost = [0, 0];
    if (target) {
      const majorIdx = base[0] >= base[1] ? 0 : 1, minorIdx = 1 - majorIdx;
      const major = topUp(target.major - base[majorIdx]), minor = topUp(target.minor - base[minorIdx]);
      add[majorIdx] = major.nv; cost[majorIdx] = major.won;
      add[minorIdx] = minor.nv; cost[minorIdx] = minor.won;
    }
    const legs = [base[0] + add[0], base[1] + add[1]];
    const own = Math.max(0, Number(node.ownNv) || 0);
    const majorNv = Math.max(legs[0], legs[1]), minorNv = Math.min(legs[0], legs[1]);
    const type = node.type || defaultType(node);
    const sales = estimateSales(node.rank, node.certified, minorNv + own);
    const rankBonus = estimateRank(node.rank, type);
    const costWon = cost[0] + cost[1];
    const allowance = (sales ?? 0) + (rankBonus ?? 0);
    const result = { legs, base, add, cost, costWon, majorNv, minorNv, own, total: own + legs[0] + legs[1], type, sales, rankBonus, allowance, net: allowance - costWon, target };
    byId.set(node.id, result);
    totals.allowance += allowance; totals.sales += sales ?? 0; totals.rankBonus += rankBonus ?? 0; totals.costWon += costWon;
    if (sales == null) totals.unsupported += 1;
    return result;
  };
  run(root);
  totals.net = totals.allowance - totals.costWon;
  return { byId, totals };
}

// 한 사람(nodeId)에게 프리셋을 하나씩 적용했을 때의 비교. 나머지 사람은 저장된 시나리오 그대로.
export function compareScenarios(root, nodeId) {
  const rows = [{ key: SCENARIO_NONE, label: "마감 없음(현재)", scenario: { key: SCENARIO_NONE } }, ...PRESETS.map((p) => ({ key: p.key, label: p.label, scenario: { key: p.key } }))];
  return rows.map((row) => {
    const { byId, totals } = simulate(root, { [nodeId]: row.scenario });
    return { ...row, node: byId.get(nodeId), totals };
  });
}

export function sampleTree() {
  let n = 1;
  const leaf = (name, own, rank = "회원") => newNode({ id: `v${++n}`, name, rank, certified: rank, ownNv: own });
  const a = newNode({ id: `v${++n}`, name: "서브1 라인 A", rank: "GD", ownNv: 60000, legs: [[leaf("A-1", 100000)], [leaf("A-2", 150000)]] });
  const b = newNode({ id: `v${++n}`, name: "서브2 라인 B", rank: "DT", ownNv: 40000, legs: [[leaf("B-1", 80000)], [leaf("B-2", 50000)]] });
  return newNode({ id: "v1", name: "나", rank: "GD", certified: "GD", ownNv: 60000, legs: [[a], [b]] });
}

// 화면에 보이는 번호(v1, v2…)를 처음부터 다시 매긴다. 저장된 옛 번호나 중복을 정리한다.
export function renumber(root) {
  let n = 0;
  walk(root, (node) => { node.id = `v${++n}`; });
  return root;
}

export function nextId(root) {
  let max = 0;
  walk(root, (node) => { const m = /^v(\d+)$/.exec(node.id); if (m) max = Math.max(max, Number(m[1])); });
  return `v${max + 1}`;
}

// 사업자 한 명 = 본 코드 + 서브1·서브2 코드(본 아래 두 라인에 하나씩). 회원은 newNode 한 개.
export function newBusiness(root, name, rank = "GD") {
  const base = { rank, certified: rank, ownNv: 0 };
  let n = Number(nextId(root).slice(1));
  const main = newNode({ ...base, id: `v${n}`, name: `${name} 본` });
  main.legs = [[newNode({ ...base, id: `v${n + 1}`, name: `${name} 서브1` })], [newNode({ ...base, id: `v${n + 2}`, name: `${name} 서브2` })]];
  return main;
}
