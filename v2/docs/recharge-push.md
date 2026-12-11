# 충전 예정 푸시 배포

## 별도 휴대폰 테스트 주소

1. 테스트 전용 Supabase 프로젝트에 NRC 스키마를 준비합니다. 운영 고객 데이터 없이 테스트 계정과 테스트 고객을 만듭니다. 그다음 아래 푸시 SQL을 실행합니다.
2. Render에서 GitHub `prepaid1215/nr-manage`의 `codex/recharge-d3-reminders` 브랜치를 별도 Docker Web Service에 연결합니다. Dockerfile은 `./v2/cloud-worker/Dockerfile`, Docker Build Context는 저장소 루트, Health Check Path는 `/health`입니다. 운영 서비스의 브랜치 설정을 변경할 필요 없이 별도 서비스에서 진행할 수 있습니다.
3. Render에 `NRC_TEST_SITE=true`, 테스트 프로젝트의 `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable key), `SUPABASE_SERVICE_ROLE_KEY`와 아래 푸시 환경 변수를 설정합니다. `RUN_BROWSER_WORKER=false`를 사용합니다. 배포 후 Render 주소의 `/preview/index.html`을 휴대폰으로 엽니다.
4. 테스트 예약에서 아래 SQL의 발송 URL을 테스트 Render 주소의 `/recharge-push/send`로 바꿉니다. 즉시 확인하려면 동일한 `net.http_post` 쿼리를 테스트 Supabase SQL Editor에서 한 번 실행합니다. 테스트 계정으로 등록한 휴대폰만 알림 대상에 포함됩니다.
5. 고객관리에서 가상의 입금 계좌와 본인 테스트 번호가 있는 고객을 등록합니다. 충전 요청 문자를 눌러 문자 앱의 받는 번호, 예정일, 입금 정보를 확인합니다. 푸시는 D-3·D-2·D-1을 원하는 조합으로 선택해 저장할 수 있습니다. 테스트할 조합에 맞춰 충전 예정일이 3일, 2일, 1일 남은 고객을 만들고 앱을 닫은 뒤 발송합니다.

## 발송 설정

1. NRC Supabase 프로젝트에서 `v2/supabase/RUN_061_RECHARGE_PUSH.sql`을 실행합니다.
2. `nrc-sync-cloud-sg`의 환경 변수에 같은 쌍에서 생성한 VAPID 공개 키와 개인 키를 각각 `RECHARGE_VAPID_PUBLIC_KEY`, `RECHARGE_VAPID_PRIVATE_KEY`로 등록합니다. 키는 패딩 없는 base64url 형식이며 공개 키는 65바이트 비압축 P-256 점, 개인 키는 32바이트 스칼라입니다. `RECHARGE_VAPID_SUBJECT`에는 운영 연락처 `mailto:` 주소를, `RECHARGE_PUSH_CRON_SECRET`에는 별도로 생성한 임의 비밀을 등록합니다.
3. 같은 발송 비밀을 Supabase Vault에 `nrc_recharge_push_cron_secret`라는 이름으로 저장한 뒤, pg_cron과 pg_net을 활성화하고 아래 SQL로 발송을 예약합니다. 서비스가 잠들어 있거나 발송이 일시 실패할 때를 고려해 한국시간 오전 9시부터 11시 55분까지 5분마다 호출합니다. 발송에 성공한 기기는 당일 다시 보내지 않습니다.

```sql
select cron.schedule(
  'nrc-recharge-d3-push',
  '*/5 0-2 * * *',
  $job$
    select net.http_post(
      url := 'https://nrc-sync-cloud-sg.onrender.com/recharge-push/send',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || decrypted_secret
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 180000
    )
    from vault.decrypted_secrets
    where name = 'nrc_recharge_push_cron_secret';
  $job$
);
```

4. 휴대폰에서 고객관리 → 충전 알림 · 입금 계좌에서 받을 날짜를 선택하고 **이 기기 푸시 켜기 · 설정 저장**을 누른 뒤 앱을 닫습니다. iPhone은 홈 화면에 추가한 앱에서 진행합니다. 예약 호출과 휴대폰 수신을 확인합니다. 알림을 누르면 고객관리로 이동합니다.
