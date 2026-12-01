-- (선택) 실패한 첫 DM을 10분마다 다시 보내기. Supabase 서울 프로젝트 → SQL Editor 에서 한 번 Run.
-- 이걸 안 해도 새 댓글·DM 알림이 올 때마다 함께 다시 보내요. 이걸 하면 조용한 시간에도 10분마다 챙겨요.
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
