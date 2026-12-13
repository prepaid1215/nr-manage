// 계보도 화면 공통: Shift + 마우스 휠(트랙패드 두 손가락)로 확대·축소한다. app.js가 한 번 설치한다.
// 맥 트랙패드 핀치(두 손가락 벌리기·오므리기)는 브라우저가 Ctrl + 휠로 보내므로, 계보도 위에서는 이것도 확대·축소로 쓴다
// (페이지 전체가 커지는 대신 계보도만 커진다).
// 맥은 Shift + 마우스 휠을 운영체제가 가로 스크롤로 바꾸면서 휠 이벤트의 shiftKey가 빠질 수 있어,
// Shift 키를 누르고 있는지 keydown/keyup으로 따로 기억해 둘 중 하나라도 참이면 Shift로 본다.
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

// 확대·축소 전에 커서 아래 지점을 기억한다: 커서 아래 박스(없으면 계보도 전체) 안에서의 비율 위치.
export function captureAnchor(canvas, x, y, doc = canvas.ownerDocument) {
  const hit = doc.elementFromPoint?.(x, y);
  const node = hit?.closest?.("[data-member], .box-node");
  const el = node && canvas.contains(node) ? node : canvas.querySelector(".tree-stage") || canvas.firstElementChild;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return { el, member: node?.dataset?.member || null, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height, x, y };
}

// 확대·축소 뒤 같은 지점이 다시 커서 아래 오도록 얼마나 움직여야 하는지(화면 픽셀).
export function anchorShift(anchor, rect) {
  return { dx: rect.left + anchor.fx * rect.width - anchor.x, dy: rect.top + anchor.fy * rect.height - anchor.y };
}

// 계보도가 다시 그려져 박스가 새 요소로 바뀌었어도 같은 회원 번호의 박스를 다시 찾는다.
function resolveAnchor(anchor, doc) {
  if (anchor.el.isConnected) return anchor.el;
  const canvas = doc.elementFromPoint?.(anchor.x, anchor.y)?.closest?.(TREE_CANVAS);
  if (!canvas) return null;
  if (anchor.member) {
    const same = canvas.querySelector(`[data-member="${CSS.escape(anchor.member)}"]`);
    if (same) return same;
  }
  return canvas.querySelector(".tree-stage") || canvas.firstElementChild;
}

// 계보도 칸을 먼저 움직이고, 칸 끝에 닿아 못 움직인 만큼은 페이지를 움직인다.
function scrollToAnchor(anchor, doc) {
  const el = resolveAnchor(anchor, doc);
  if (!el) return;
  const { dx, dy } = anchorShift(anchor, el.getBoundingClientRect());
  const canvas = el.closest(TREE_CANVAS);
  let restX = dx;
  let restY = dy;
  if (canvas) {
    const left = canvas.scrollLeft;
    const top = canvas.scrollTop;
    canvas.scrollLeft = left + dx;
    canvas.scrollTop = top + dy;
    restX = dx - (canvas.scrollLeft - left);
    restY = dy - (canvas.scrollTop - top);
  }
  if (Math.abs(restX) > 1 || Math.abs(restY) > 1) doc.defaultView?.scrollBy(restX, restY);
}

function nudge(canvas, action) {
  const target = canvas.querySelector(".tree-stage") || canvas.firstElementChild;
  if (!target) return;
  const current = Number(target.style.zoom) || 1;
  const next = Math.min(MAX, Math.max(MIN, Number((current + (action === "in" ? 0.1 : -0.1)).toFixed(2))));
  target.style.zoom = next;
}

// 이 휠을 계보도 확대·축소로 쓸지: "shift"(Shift + 휠), "pinch"(트랙패드 핀치 = Ctrl + 휠), 아니면 null.
export function zoomGesture(event, shiftHeld = false) {
  if (event.metaKey || event.altKey) return null;
  if (event.ctrlKey) return "pinch";
  if (event.shiftKey || shiftHeld) return "shift";
  return null;
}

export function installShiftWheelZoom(doc = document) {
  if (doc.__nrcShiftWheelZoom) return;
  doc.__nrcShiftWheelZoom = true;
  let total = 0;
  let last = 0;
  let shiftHeld = false;
  const win = doc.defaultView || window;
  const track = (event) => {
    if (event.key === "Shift") shiftHeld = event.type === "keydown";
    else if (event.shiftKey === false) shiftHeld = false;
  };
  win.addEventListener("keydown", track, true);
  win.addEventListener("keyup", track, true);
  win.addEventListener("blur", () => (shiftHeld = false));
  doc.addEventListener(
    "wheel",
    (event) => {
      const gesture = zoomGesture(event, shiftHeld);
      if (!gesture) return;
      const canvas = event.target?.closest?.(TREE_CANVAS);
      if (!canvas) return;
      event.preventDefault(); // 가로 스크롤이나 페이지 전체 확대 대신 계보도만 확대·축소한다.
      const now = Date.now();
      if (now - last > 400) total = 0; // 잠깐 멈췄다 다시 굴리면 새로 센다.
      last = now;
      // 핀치는 작은 값이 촘촘히 와서 더 작은 단위로 센다.
      const result = accumulate(total, wheelDelta(event), gesture === "pinch" ? 12 : STEP);
      total = result.total;
      if (!result.action) return;
      // 커서 아래 지점을 기준으로 확대·축소한다(왼쪽 위 기준이면 보던 곳이 화면 밖으로 밀려난다).
      const anchor = captureAnchor(canvas, event.clientX, event.clientY, doc);
      const button = findZoomButton(canvas, result.action);
      if (button) button.click();
      else nudge(canvas, result.action);
      if (anchor) scrollToAnchor(anchor, doc);
    },
    { passive: false },
  );
}
