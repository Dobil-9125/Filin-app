-- FILIN 인스타 성과 자동 정리 표 SQL
-- Supabase(서울 프로젝트) 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고,
-- 맨 아래 '여기에_IG_VERIFY_TOKEN' 을 Edge Function Secrets 의 IG_VERIFY_TOKEN 값으로 바꾼 뒤 Run 을 누르세요.
-- 다시 실행해도 문제없게 만들었어요.
--
-- 숫자는 ig-insights Edge Function 이 하루 두 번(오전 6시, 오후 6시) 인스타에서 받아 와 여기에 쌓아요.
-- 계정과 토큰은 자동 DM 의 ig_dm_accounts 표를 그대로 써요(계정을 거기 추가하면 성과도 같이 모여요).
-- 표 3개 모두 앱·웹에서는 직접 읽을 수 없고(잠금장치만 켜고 허용 규칙 없음), 서버만 관리자 키로 써요.
--
--  ig_insights_week      : 계정별 주간 합계 (월~일, 한국 시간). 조회, 도달(팔로워/비팔로워), 반응, 팔로우·언팔로우
--  ig_insights_media     : 게시물·릴스·스토리별 최신 숫자 (조회, 도달, 좋아요, 댓글, 저장, 공유 …)
--  ig_insights_followers : 하루 한 번 팔로워 수 기록 (주간 변화 계산용)

create table if not exists public.ig_insights_week (
  account            text not null,            -- 인스타 사용자 이름 (예: tasteofthewild.kr)
  week_start         date not null,            -- 그 주 월요일
  views              bigint,                   -- 조회 (같은 사람이 여러 번 보면 여러 번)
  views_follower     bigint,
  views_nonfollower  bigint,
  reach              bigint,                   -- 조회한 사람 수 (도달, 메타 추정값)
  reach_follower     bigint,
  reach_nonfollower  bigint,
  accounts_engaged   bigint,                   -- 반응한 사람 수
  total_interactions bigint,                   -- 반응 합계
  likes              bigint,
  comments           bigint,
  shares             bigint,
  saves              bigint,
  follows            bigint,                   -- 새로 팔로우한 수
  unfollows          bigint,                   -- 팔로우 끊은 수
  profile_links_taps bigint,                   -- 프로필 링크·버튼 누른 수
  raw                jsonb,                    -- 메타가 준 그대로 (문제 확인용)
  updated_at         timestamptz not null default now(),
  primary key (account, week_start)
);

create table if not exists public.ig_insights_media (
  media_id           text primary key,
  account            text not null,
  posted_at          timestamptz,
  kind               text,                     -- 피드 / 릴스 / 스토리
  media_type         text,                     -- IMAGE, VIDEO, CAROUSEL_ALBUM
  caption            text,
  permalink          text,
  thumbnail          text,
  views              bigint,
  reach              bigint,
  likes              bigint,
  comments           bigint,
  saved              bigint,
  shares             bigint,
  total_interactions bigint,
  follows            bigint,
  profile_visits     bigint,
  replies            bigint,                   -- 스토리 답장
  avg_watch_ms       bigint,                   -- 릴스 평균 시청 시간(밀리초)
  raw                jsonb,
  updated_at         timestamptz not null default now()
);
create index if not exists ig_insights_media_acc_idx on public.ig_insights_media (account, posted_at desc);

create table if not exists public.ig_insights_followers (
  account         text not null,
  day             date not null,               -- 한국 날짜
  followers_count bigint,
  media_count     bigint,
  updated_at      timestamptz not null default now(),
  primary key (account, day)
);

alter table public.ig_insights_week enable row level security;
alter table public.ig_insights_media enable row level security;
alter table public.ig_insights_followers enable row level security;

-- 하루 두 번(한국 시간 오전 6시·오후 6시 = UTC 21시·9시) 숫자 모으기 예약.
-- 스토리는 24시간이 지나면 숫자를 못 받아서 하루 두 번 돌려요.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('ig-insights') where exists (select 1 from cron.job where jobname = 'ig-insights');
select cron.schedule('ig-insights', '0 9,21 * * *', $$
  select net.http_post(
    url := 'https://eiojasxqcgfhypzvgdzp.supabase.co/functions/v1/ig-insights?job=collect',
    headers := jsonb_build_object('x-insights-key', '여기에_IG_VERIFY_TOKEN', 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
