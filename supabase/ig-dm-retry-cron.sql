-- 10분마다: 실패한 첫 DM 다시 보내기 + 메타 알림이 안 온 "놓친 댓글" 챙기기. Supabase 서울 프로젝트 → SQL Editor 에서 한 번 Run.
-- 재전송은 새 알림이 올 때도 함께 돌지만, 놓친 댓글 챙기기는 이 예약으로만 돌아요.
-- 아래 '여기에_IG_VERIFY_TOKEN' 을 Edge Function Secrets 의 IG_VERIFY_TOKEN 값으로 바꿔서 실행해요.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('ig-dm-retry') where exists (select 1 from cron.job where jobname = 'ig-dm-retry');
select cron.schedule('ig-dm-retry', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://eiojasxqcgfhypzvgdzp.supabase.co/functions/v1/ig-dm?job=retry',
    headers := jsonb_build_object('x-retry-key', '여기에_IG_VERIFY_TOKEN', 'Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
$$);
