# 충전 예정 푸시 배포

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

4. 클라우드와 GitHub Pages가 반영되면 테스트 계정과 테스트 고객으로 확인합니다. 휴대폰에서 고객관리 → 충전 알림 · 입금 계좌 → 이 기기 D-3 푸시 켜기를 누른 뒤 앱을 닫습니다. iPhone은 홈 화면에 추가한 앱에서 진행합니다. 다음 충전 예정일이 3일 뒤인 테스트 고객을 등록한 뒤, 예약 호출과 휴대폰 수신을 확인합니다. 알림을 누르면 고객관리로 이동합니다.
