// 앱 설치와 충전 예정 푸시를 처리하는 서비스 워커.
// 일부러 아무것도 캐시하지 않는다 - 캐시를 쓰면 업데이트가 반영 안 되고
// 예전 버전이 계속 보이는 문제가 생기기 쉽다. 항상 네트워크로 최신 버전을 받는다.
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method === "GET" && request.mode === "navigate" && new URL(request.url).origin === self.location.origin) {
    event.respondWith(fetch(request, { cache: "no-cache" }));
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data?.json() || {}; } catch {}
  const count = Number(data.count);
  const groups = [3, 2, 1].flatMap(day => {
    const groupCount = Number(data.days?.[day]);
    return Number.isSafeInteger(groupCount) && groupCount > 0 ? ["D-" + day + " " + groupCount + "명"] : [];
  });
  const fallback = Number.isSafeInteger(count) && count > 0
    ? `3일 뒤 충전 예정 고객이 ${count}명 있습니다.`
    : "고객관리에서 충전 예정일을 확인해 주세요.";
  const body = data.test ? "충전 예정 고객 D-3 1명 (예시)" :
    (groups.length ? "충전 예정 고객 " + groups.join(" · ") : fallback);
  event.waitUntil(self.registration.showNotification(data.test ? "NRC 테스트 알림" : "NRC 충전 예정 알림", {
    body,
    icon: new URL("./icon-192.png", self.registration.scope).href,
    tag: `recharge-${data.date || "due"}`,
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL("./index.html?page=customers", self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(self.registration.scope));
    if (existing) {
      const navigated = await existing.navigate(url).catch(() => null);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(url);
  })());
});
