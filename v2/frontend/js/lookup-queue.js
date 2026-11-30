// 기록 탭 "NRC에서 찾기"를 서버 대기열 작업으로 요청하고 결과를 기다린다.
// 승인된 수집 PC가 대신 찾으므로 요청자 PC에 NRC Sync가 없어도 된다. 서버가 처리할 수 있는 최신 수집기 PC가 없다고
// 답하면(NO_LOOKUP_PC) 지금까지 쓰던 이 PC의 NRC Sync 직접 호출(fallback)로 되돌아간다.
// 네트워크·화면 의존 없이 테스트할 수 있도록 호출 함수를 받아서 쓴다.

export const POLL_INTERVAL_MS = 2000;
export const POLL_MAX_MS = 180000; // 서버가 대기 120초 + 실행 240초를 넘으면 스스로 실패 처리하지만 화면은 3분까지만 기다린다.

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runQueuedLookup({
  request, status, fallback, onProgress = () => {}, sleep = defaultSleep,
  intervalMs = POLL_INTERVAL_MS, maxMs = POLL_MAX_MS,
}) {
  let created;
  try {
    created = await request();
  } catch (error) {
    // 새 수집기가 아직 배포되지 않았거나 켜진 PC가 없으면 이 PC의 NRC Sync를 직접 부른다.
    if (error?.code === "NO_LOOKUP_PC" && fallback) {
      onProgress("local");
      return fallback();
    }
    throw error;
  }
  onProgress("queued");
  const waited = { ms: 0 };
  let lastStatus = "QUEUED";
  while (waited.ms <= maxMs) {
    await sleep(intervalMs);
    waited.ms += intervalMs;
    const data = await status(created.id);
    if (data.status === "DONE") return { ok: true, ...(data.result || {}) };
    if (data.status === "ERROR") throw new Error(data.message || "NRC에서 회원을 찾지 못했습니다.");
    if (data.status !== lastStatus) {
      lastStatus = data.status;
      onProgress(data.status === "RUNNING" ? "running" : "queued");
    }
  }
  throw new Error("수집 PC에서 결과를 받지 못했습니다. 잠시 후 다시 시도해 주세요.");
}
