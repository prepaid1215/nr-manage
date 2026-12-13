// 계보도 화면 공통: Shift + 마우스 휠(트랙패드 두 손가락)로 확대·축소한다. app.js가 한 번 설치한다.
// 화면마다 이미 있는 − / ＋ 버튼을 대신 눌러서, 각 화면의 확대 상태·"100%" 표시와 어긋나지 않게 한다.
// 버튼이 없는 계보도(실적 탭의 작은 계보도 등)는 그 안의 계보도 요소에 직접 zoom을 준다.
// Shift를 누르면 브라우저가 세로 휠을 가로 이동(deltaX)으로 바꿔 보내므로 둘 중 큰 값을 쓴다.

export const TREE_CANVAS = ".pannable-tree, .box-tree, .family-tree";
const ZOOM_IN = '[data-cl-zoom="in"], [data-ct-zoom="in"], [data-mc-zoom="in"], [data-st-zoom="in"], #boxZoomIn, #treeZoomIn, #adminZoomIn';
const ZOOM_OUT = '[data-cl-zoom="out"], [data-ct-zoom="out"], [data-mc-zoom="out"], [data-st-zoom="out"], #boxZoomOut, #treeZoomOut, #adminZoomOut';
const STEP = 60; // 이만큼 굴리면 한 단계(마우스 휠 한 칸 ≈ 100, 트랙패드는 작은 값이 여러 번)
const MIN = 0.3;
const MAX = 1.6;

// 휠 이벤트 하나의 이동량(픽셀 기준). 줄 단위(deltaMode 1)는 픽셀로 바꾼다.
export function wheelDelta(event) {
  const raw = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
  return event.deltaMode === 1 ? raw * 33 : event.deltaMode === 2 ? raw * 400 : raw;
}

// 쌓인 이동량으로 한 단계를 정한다: 위로(음수) = 확대, 아래로(양수) = 축소.
export function accumulate(total, delta, step = STEP) {
  const next = total + delta;
  if (Math.abs(next) < step) return { total: next, action: null };
  return { total: 0, action: next < 0 ? "in" : "out" };
}

// 이 경계(카드·대화상자) 밖의 버튼은 다른 계보도의 것이므로 찾지 않는다.
const SCOPE = ".card, dialog";

// 계보도에서 가장 가까운 화면의 확대/축소 버튼을 찾는다(계보도를 감싸는 요소부터 바깥으로, 그 카드 안에서만).
export function findZoomButton(canvas, action) {
  const selector = action === "in" ? ZOOM_IN : ZOOM_OUT;
  for (let el = canvas; el && el !== el.ownerDocument?.documentElement; el = el.parentElement) {
    const button = el.querySelector?.(selector);
    if (button && !button.disabled) return button;
    if (el.matches?.(SCOPE)) break;
  }
  return null;
}

function nudge(canvas, action) {
  const target = canvas.querySelector(".tree-stage") || canvas.firstElementChild;
  if (!target) return;
  const current = Number(target.style.zoom) || 1;
  const next = Math.min(MAX, Math.max(MIN, Number((current + (action === "in" ? 0.1 : -0.1)).toFixed(2))));
  target.style.zoom = next;
}

export function installShiftWheelZoom(doc = document) {
  if (doc.__nrcShiftWheelZoom) return;
  doc.__nrcShiftWheelZoom = true;
  let total = 0;
  let last = 0;
  doc.addEventListener(
    "wheel",
    (event) => {
      if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      const canvas = event.target?.closest?.(TREE_CANVAS);
      if (!canvas) return;
      event.preventDefault(); // Shift+휠의 가로 스크롤 대신 확대·축소만 한다.
      const now = Date.now();
      if (now - last > 400) total = 0; // 잠깐 멈췄다 다시 굴리면 새로 센다.
      last = now;
      const result = accumulate(total, wheelDelta(event));
      total = result.total;
      if (!result.action) return;
      const button = findZoomButton(canvas, result.action);
      if (button) button.click();
      else nudge(canvas, result.action);
    },
    { passive: false },
  );
}
