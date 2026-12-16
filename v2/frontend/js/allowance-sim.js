// 수당 시뮬레이션(관리자 전용): 가상 계보도를 직접 만들고 박스마다 마감 시나리오(80/80·160/160·300/300·하프루비·직접 입력)를 적용해
// 매출장려금·직급장려금과 투입 매출을 비교한다. 실제 회원 데이터와 연결하지 않고 이 브라우저에만 저장한다.
import { ranks } from "./closing-allowance.js?v=20261212-8";
import { PRESETS, SCENARIO_NONE, SCENARIO_CUSTOM, newNode, walk, findNode, simulate, compareScenarios, defaultType, sampleTree } from "./allowance-sim-logic.js?v=20261217-1";

const STORAGE_KEY = "nrc.allowanceSim.v1";
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("ko-KR");
const won = (n) => `${fmt(n)}원`;

function loadTree() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && saved.id && Array.isArray(saved.legs)) return saved;
  } catch {}
  return sampleTree();
}

export function allowanceSimPage(root) {
  let tree = loadTree();
  let selected = tree.id;
  const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tree)); } catch {} };

  const options = (list, current) => list.map((item) => `<option value="${safe(item)}"${item === current ? " selected" : ""}>${safe(item)}</option>`).join("");

  const nodeHtml = (node, results, depthPath = "") => {
    const r = results.byId.get(node.id);
    const scenarioKey = node.scenario?.key || SCENARIO_NONE;
    const scenarioOptions = [[SCENARIO_NONE, "마감 없음"], ...PRESETS.map((p) => [p.key, p.label]), [SCENARIO_CUSTOM, "직접 입력"]]
      .map(([key, label]) => `<option value="${key}"${key === scenarioKey ? " selected" : ""}>${label}</option>`).join("");
    const type = node.type || defaultType(node);
    const custom = scenarioKey === SCENARIO_CUSTOM
      ? `<label>대실적 NV<input type="number" min="0" step="10000" value="${safe(node.scenario.major ?? 0)}" data-sim-field="${node.id}:scenario.major"></label><label>소실적 NV<input type="number" min="0" step="10000" value="${safe(node.scenario.minor ?? 0)}" data-sim-field="${node.id}:scenario.minor"></label>`
      : "";
    const salesText = r.sales == null ? '<span class="sim-warn" title="이 직급·실적은 지급 구간 밖이거나 인증직급 확인이 필요합니다">구간 밖</span>' : won(r.sales);
    const legsHtml = node.legs.map((leg, index) => `<div class="sim-leg"><h5>서브${index + 1} 라인 <small>${fmt(r.legs[index])} NV${r.add[index] ? ` · 채움 +${fmt(r.add[index])}` : ""}</small></h5>${leg.map((child) => nodeHtml(child, results)).join("")}<button type="button" class="secondary compact" data-sim-add="${node.id}:${index}">+ 사람 추가</button></div>`).join("");
    return `<div class="sim-node${node.id === selected ? " selected" : ""}" data-sim-node="${node.id}">
      <div class="sim-card">
        <div class="sim-row sim-head"><input class="sim-name" value="${safe(node.name)}" data-sim-field="${node.id}:name" aria-label="이름"><button type="button" class="secondary compact" data-sim-select="${node.id}">${node.id === selected ? "비교 중" : "비교 대상"}</button>${node.id === tree.id ? "" : `<button type="button" class="secondary compact" data-sim-del="${node.id}" aria-label="삭제">삭제</button>`}</div>
        <div class="sim-row sim-fields">
          <label>직급<select data-sim-field="${node.id}:rank">${options(ranks, node.rank)}</select></label>
          <label>인증직급<select data-sim-field="${node.id}:certified">${options(ranks, node.certified)}</select></label>
          <label>본인 NV<input type="number" min="0" step="10000" value="${safe(node.ownNv)}" data-sim-field="${node.id}:ownNv"></label>
          <label>직급장려금<select data-sim-field="${node.id}:type"><option value="new"${type === "new" ? " selected" : ""}>신규 승급</option><option value="keep"${type === "keep" ? " selected" : ""}>유지</option></select></label>
          <label>마감<select data-sim-field="${node.id}:scenario.key">${scenarioOptions}</select></label>${custom}
        </div>
        <div class="sim-result">
          <span>대 <b>${fmt(r.majorNv)}</b> / 소 <b>${fmt(r.minorNv)}</b> NV · 총 ${fmt(r.total)}</span>
          <span>매출장려금 ${salesText} + 직급장려금 ${won(r.rankBonus ?? 0)} = <b>${won(r.allowance)}</b></span>
          ${r.costWon ? `<span class="sim-cost">투입 매출 ${won(r.costWon)} · 순 <b class="${r.net >= 0 ? "sim-up" : "sim-down"}">${r.net >= 0 ? "+" : "-"}${won(Math.abs(r.net))}</b></span>` : ""}
        </div>
      </div>
      <div class="sim-legs">${legsHtml}</div>
    </div>`;
  };

  const compareHtml = (results) => {
    const target = findNode(tree, selected) || tree;
    const rows = compareScenarios(tree, target.id);
    return `<section class="card"><h2>시나리오 비교 · ${safe(target.name)}</h2><p class="help">선택한 사람에게 프리셋을 하나씩 적용했을 때의 결과입니다. 다른 박스는 지금 설정 그대로 두고 비교합니다. 순이익은 수당에서 부족분을 채우는 투입 매출을 뺀 값입니다. 매출장려금이 "구간 밖"이면 그 직급으로는 받을 수 없는 실적입니다(예: GD는 소실적 150만 NV까지). 위 박스의 직급을 올려서 다시 비교해 보세요.</p>
      <div class="rc-wrap"><table class="rc-table"><thead><tr><th>시나리오</th><th class="num">대실적</th><th class="num">소실적</th><th class="num">매출장려금</th><th class="num">직급장려금</th><th class="num">투입 매출</th><th class="num">이 사람 순이익</th><th class="num">전체 수당</th><th class="num">전체 투입</th><th class="num">전체 순이익</th></tr></thead><tbody>${rows.map((row) => `<tr><td><b>${safe(row.label)}</b></td><td class="num">${fmt(row.node.majorNv)}</td><td class="num">${fmt(row.node.minorNv)}</td><td class="num">${row.node.sales == null ? "구간 밖" : fmt(row.node.sales)}</td><td class="num">${fmt(row.node.rankBonus ?? 0)}</td><td class="num">${fmt(row.node.costWon)}</td><td class="num">${fmt(row.node.net)}</td><td class="num">${fmt(row.totals.allowance)}</td><td class="num">${fmt(row.totals.costWon)}</td><td class="num"><b>${fmt(row.totals.net)}</b></td></tr>`).join("")}</tbody></table></div></section>`;
  };

  const draw = () => {
    if (!findNode(tree, selected)) selected = tree.id;
    const results = simulate(tree);
    const t = results.totals;
    root.innerHTML = `<section class="card"><div class="section-head"><div><h2>수당 시뮬레이션 <small class="help">관리자 전용 · 가상 계보도</small></h2><p class="help">사람을 직접 추가해 가상 계보도를 만들고, 박스마다 마감 시나리오를 골라 수당을 계산합니다. 실제 회원 데이터와는 연결되지 않고 이 브라우저에만 저장됩니다. 금액은 현재 수당 계산식 기준의 예상치입니다.</p></div><div class="sim-actions"><button type="button" class="secondary compact" data-sim-sample>예시 불러오기</button><button type="button" class="secondary compact" data-sim-reset>빈 계보도</button></div></div>
      <div class="sim-totals"><div><small>전체 수당</small><b>${won(t.allowance)}</b></div><div><small>투입 매출</small><b>${won(t.costWon)}</b></div><div><small>순이익</small><b class="${t.net >= 0 ? "sim-up" : "sim-down"}">${t.net >= 0 ? "" : "-"}${won(Math.abs(t.net))}</b></div>${t.unsupported ? `<div><small>구간 밖 박스</small><b class="sim-warn">${t.unsupported}개</b></div>` : ""}</div></section>
      ${compareHtml(results)}
      <section class="card"><h2>가상 계보도</h2><p class="help">대실적·소실적 목표를 채우는 매출은 큰 쪽 라인과 작은 쪽 라인에 각각 넣고, 마감 규칙대로 1,000원 단위(1,000원 = 810 NV, 최소 1만 원)로 계산합니다. 채운 NV는 위 박스의 라인에 합산됩니다.</p><div class="sim-tree">${nodeHtml(tree, results)}</div></section>`;
  };

  const setField = (node, path, raw) => {
    const [first, second] = path.split(".");
    if (first === "scenario") {
      node.scenario = { ...(node.scenario || { key: SCENARIO_NONE }) };
      node.scenario[second] = second === "key" ? raw : Math.max(0, Number(raw) || 0);
      return;
    }
    if (first === "ownNv") node.ownNv = Math.max(0, Number(raw) || 0);
    else if (first === "rank") { node.rank = raw; if (ranks.indexOf(node.certified) < ranks.indexOf(raw)) node.certified = raw; node.type = ""; }
    else if (first === "certified") { node.certified = raw; node.type = ""; }
    else node[first] = raw;
  };

  root.onchange = (event) => {
    const field = event.target.closest("[data-sim-field]");
    if (!field) return;
    const [id, path] = field.dataset.simField.split(":");
    const node = findNode(tree, id);
    if (!node) return;
    setField(node, path, field.value);
    save();
    draw();
  };
  root.onclick = (event) => {
    const add = event.target.closest("[data-sim-add]");
    const del = event.target.closest("[data-sim-del]");
    const select = event.target.closest("[data-sim-select]");
    if (add) {
      const [id, leg] = add.dataset.simAdd.split(":");
      const node = findNode(tree, id);
      if (node) { const child = newNode({ name: "새 사람", rank: "회원", ownNv: 0 }); node.legs[Number(leg)].push(child); }
    } else if (del) {
      walk(tree, (node) => { node.legs = node.legs.map((leg) => leg.filter((child) => child.id !== del.dataset.simDel)); });
    } else if (select) {
      selected = select.dataset.simSelect;
    } else if (event.target.closest("[data-sim-sample]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 예시로 바꿀까요?")) return;
      tree = sampleTree(); selected = tree.id;
    } else if (event.target.closest("[data-sim-reset]")) {
      if (!confirm("지금 만든 가상 계보도를 지우고 빈 계보도로 시작할까요?")) return;
      tree = newNode({ id: "root", name: "나", rank: "GD", certified: "GD", ownNv: 0 }); selected = tree.id;
    } else return;
    save();
    draw();
  };
  draw();
}
