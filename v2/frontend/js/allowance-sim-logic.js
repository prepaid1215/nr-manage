// 수당 시뮬레이션(관리자 전용): 가상 계보도에 마감 시나리오를 적용해 매출장려금·직급장려금과 투입 매출을 계산한다.
// 박스 하나 = 사람 한 명. 사업자는 코드 3개(본·서브1·서브2), 회원은 코드 1개. 아래 사람은 박스 전체(왼쪽/오른쪽 라인)에 붙고 본 코드의 대·소실적이 된다.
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

export function defaultType(code) {
  return ranks.indexOf(code.certified) > ranks.indexOf(code.rank) ? "keep" : "new";
}

export function newCode(fields = {}) {
  const rank = fields.rank ?? "GD";
  return { label: fields.label ?? "", rank, certified: fields.certified ?? rank, ownNv: fields.ownNv ?? 0, type: fields.type ?? "", scenario: fields.scenario ?? { key: SCENARIO_NONE } };
}

let seq = 0;
// kind: "biz"(코드 3개) | "member"(코드 1개). rank·certified·ownNv는 모든 코드의 기본값.
export function newPerson(fields = {}) {
  seq += 1;
  const kind = fields.kind === "biz" ? "biz" : "member";
  const base = { rank: fields.rank ?? (kind === "biz" ? "GD" : "회원"), certified: fields.certified, ownNv: fields.ownNv ?? 0 };
  const codes = fields.codes ?? (kind === "biz" ? BUSINESS_LABELS.map((label) => newCode({ ...base, label })) : [newCode(base)]);
  return { id: fields.id || `n${Date.now().toString(36)}${seq}`, name: fields.name ?? (kind === "biz" ? "새 사업자" : "새 회원"), kind, codes, legs: fields.legs ?? [[], []] };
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

// 예전 저장 형식(박스 하나가 코드 하나)을 회원 박스로 바꾼다.
export function migrate(node) {
  if (!node || !Array.isArray(node.legs)) return null;
  const legs = node.legs.map((leg) => (Array.isArray(leg) ? leg.map(migrate).filter(Boolean) : []));
  while (legs.length < 2) legs.push([]);
  if (Array.isArray(node.codes) && node.codes.length) return { ...node, legs };
  return { id: node.id, name: node.name, kind: "member", codes: [newCode({ rank: node.rank, certified: node.certified, ownNv: node.ownNv, type: node.type, scenario: node.scenario })], legs };
}

export const codeKey = (id, index) => `${id}:${index}`;

// overrides: { ["id:코드번호"]: scenario } — 저장된 시나리오 대신 쓸 값(비교표용).
export function simulate(root, overrides = {}) {
  const byId = new Map();
  const totals = { allowance: 0, sales: 0, rankBonus: 0, costWon: 0, net: 0, unsupported: 0 };
  const run = (person) => {
    const legBase = person.legs.map((leg) => leg.reduce((sum, child) => sum + run(child).total, 0));
    const codes = person.codes.map((code, index) => {
      const base = index === 0 ? legBase : [0, 0];
      const key = codeKey(person.id, index);
      const scenario = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : code.scenario;
      const target = scenarioTarget(scenario);
      const add = [0, 0], cost = [0, 0];
      if (target) {
        const majorIdx = base[0] >= base[1] ? 0 : 1, minorIdx = 1 - majorIdx;
        const major = topUp(target.major - base[majorIdx]), minor = topUp(target.minor - base[minorIdx]);
        add[majorIdx] = major.nv; cost[majorIdx] = major.won;
        add[minorIdx] = minor.nv; cost[minorIdx] = minor.won;
      }
      const legs = [base[0] + add[0], base[1] + add[1]];
      const own = Math.max(0, Number(code.ownNv) || 0);
      const majorNv = Math.max(legs[0], legs[1]), minorNv = Math.min(legs[0], legs[1]);
      const type = code.type || defaultType(code);
      const sales = estimateSales(code.rank, code.certified, minorNv + own);
      const rankBonus = estimateRank(code.rank, type);
      const costWon = cost[0] + cost[1];
      const allowance = (sales ?? 0) + (rankBonus ?? 0);
      if (sales == null) totals.unsupported += 1;
      return { legs, base, add, cost, costWon, majorNv, minorNv, own, total: own + legs[0] + legs[1], type, sales, rankBonus, allowance, net: allowance - costWon, target };
    });
    const sum = (field) => codes.reduce((s, c) => s + (c[field] ?? 0), 0);
    const result = { codes, legBase, total: sum("total"), allowance: sum("allowance"), costWon: sum("costWon"), sales: sum("sales"), rankBonus: sum("rankBonus") };
    result.net = result.allowance - result.costWon;
    byId.set(person.id, result);
    totals.allowance += result.allowance; totals.sales += result.sales; totals.rankBonus += result.rankBonus; totals.costWon += result.costWon;
    return result;
  };
  run(root);
  totals.net = totals.allowance - totals.costWon;
  return { byId, totals };
}

// 한 코드(id의 index번째)에 프리셋을 하나씩 적용했을 때의 비교. 나머지는 저장된 시나리오 그대로.
export function compareScenarios(root, id, index = 0) {
  const rows = [{ key: SCENARIO_NONE, label: "마감 없음", scenario: { key: SCENARIO_NONE } }, ...PRESETS.map((p) => ({ key: p.key, label: p.label, scenario: { key: p.key } }))];
  return rows.map((row) => {
    const { byId, totals } = simulate(root, { [codeKey(id, index)]: row.scenario });
    return { ...row, person: byId.get(id), node: byId.get(id).codes[index], totals };
  });
}

export function sampleTree() {
  let n = 1;
  const id = () => `v${++n}`;
  const a = newPerson({ id: id(), name: "A", kind: "biz", rank: "GD", ownNv: 60000, legs: [[newPerson({ id: id(), name: "A-1", ownNv: 100000 })], [newPerson({ id: id(), name: "A-2", ownNv: 150000 })]] });
  const b = newPerson({ id: id(), name: "B", kind: "member", rank: "DT", ownNv: 40000, legs: [[newPerson({ id: id(), name: "B-1", ownNv: 80000 })], [newPerson({ id: id(), name: "B-2", ownNv: 50000 })]] });
  return newPerson({ id: "v1", name: "나", kind: "biz", rank: "GD", ownNv: 60000, legs: [[a], [b]] });
}
