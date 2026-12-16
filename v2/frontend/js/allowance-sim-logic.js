// 수당 시뮬레이션(관리자 전용): 가상 계보도에 마감 시나리오를 적용해 매출장려금·직급장려금과 투입 매출을 계산한다.
// 박스 하나 = 코드 하나(실제 계보도와 같은 구조). 코드마다 왼쪽·오른쪽 라인이 하나씩 있고, 사업자를 놓으면 본 코드 아래에 서브1·서브2 코드가 붙는다.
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
export const BUSINESS_LABELS = ["본", "서브1", "서브2"];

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
// node: 코드 하나. group = 같은 사람(사업자의 본·서브1·서브2)을 묶는 값, label = 본/서브1/서브2.
export function newNode(fields = {}) {
  seq += 1;
  const rank = fields.rank ?? "GD";
  return {
    id: fields.id || `n${Date.now().toString(36)}${seq}`,
    group: fields.group ?? "",
    name: fields.name ?? "새 사람",
    label: fields.label ?? "본",
    rank,
    certified: fields.certified ?? rank,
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

// 저장된 계보도를 현재 형식으로 맞춘다(라인당 하나, group·label 채움).
export function migrate(node) {
  if (!node || !Array.isArray(node.legs) || !node.id) return null;
  const legs = [0, 1].map((i) => (Array.isArray(node.legs[i]) ? node.legs[i].slice(0, 1).map(migrate).filter(Boolean) : []));
  return { ...newNode({ ...node }), group: node.group || node.id, label: node.label || "본", legs };
}

// 라인(leg)에 놓을 새 박스를 만든다. kind: "biz" → 본 + 서브1·서브2(본 아래 두 라인), "member" → 본 하나.
export function buildGroup(root, kind, name, rank) {
  let n = Number(nextId(root).slice(1));
  const group = `g${Date.now().toString(36)}${n}`;
  const mk = (label) => newNode({ id: `v${n++}`, group, name, label, rank: rank ?? (kind === "biz" ? "GD" : "회원") });
  const main = mk("본");
  if (kind === "biz") main.legs = [[mk("서브1")], [mk("서브2")]];
  return main;
}

// 놓을 수 있는 빈 라인인지(라인당 하나).
export function canPlace(node, legIndex) {
  return Boolean(node) && (legIndex === 0 || legIndex === 1) && node.legs[legIndex].length === 0;
}

export function place(root, parentId, legIndex, kind, name, rank) {
  const parent = findNode(root, parentId);
  if (!canPlace(parent, legIndex)) return null;
  const child = buildGroup(root, kind, name, rank);
  parent.legs[legIndex].push(child);
  return child;
}

// 서브 코드는 따로 지우지 않고 사람(본) 단위로 지운다. 루트는 지울 수 없다.
export function removeNode(root, id) {
  if (root.id === id) return false;
  let removed = false;
  walk(root, (node) => {
    node.legs = node.legs.map((leg) => leg.filter((child) => { if (child.id === id) { removed = true; return false; } return true; }));
  });
  return removed;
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

// 한 코드(nodeId)에 프리셋을 하나씩 적용했을 때의 비교. 나머지 코드는 저장된 시나리오 그대로.
export function compareScenarios(root, nodeId) {
  const rows = [{ key: SCENARIO_NONE, label: "마감 없음", scenario: { key: SCENARIO_NONE } }, ...PRESETS.map((p) => ({ key: p.key, label: p.label, scenario: { key: p.key } }))];
  return rows.map((row) => {
    const { byId, totals } = simulate(root, { [nodeId]: row.scenario });
    return { ...row, node: byId.get(nodeId), totals };
  });
}

export function sampleTree() {
  const root = buildGroup(newNode({ id: "v0" }), "biz", "나", "GD");
  root.legs.forEach((leg) => leg.forEach((sub) => { sub.ownNv = 0; }));
  root.ownNv = 60000;
  place(root, root.legs[0][0].id, 0, "member", "회원1", "회원").ownNv = 100000;
  place(root, root.legs[0][0].id, 1, "member", "회원2", "회원").ownNv = 150000;
  place(root, root.legs[1][0].id, 0, "member", "회원3", "회원").ownNv = 80000;
  return renumber(root);
}
