-- FILIN 인스타 지켜보기 표 SQL: 경쟁 계정 지켜보기 + 우리 계정 태그·멘션·스토리 멘션 모으기
-- Supabase(서울 프로젝트) 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고,
-- 맨 아래 '여기에_IG_VERIFY_TOKEN' 을 Edge Function Secrets 의 IG_VERIFY_TOKEN 값으로 바꾼 뒤 Run 을 누르세요.
-- 다시 실행해도 문제없게 만들었어요.
--
-- 모으는 일은 ig-watch Edge Function(하루 두 번) 과 ig-dm(멘션·스토리 멘션 알림이 올 때)이 해요.
-- 표는 모두 앱·웹에서 직접 읽을 수 없고(잠금장치만 켬), 서버만 관리자 키로 써요.
--
--  ig_watch_targets  : 지켜볼 경쟁 계정 목록. Table Editor 에서 한 줄씩 넣고 빼요 (active 끄면 쉬어요)
--  ig_watch_accounts : 경쟁 계정 하루 한 줄 기록 (팔로워 수, 게시물 수)
--  ig_watch_media    : 모은 게시물. source 로 구분해요
--                        competitor    = 경쟁 계정의 최근 게시물 (source_key = 그 계정)
--                        tag           = 고객이 사진에 우리 계정을 태그한 게시물 (source_key = 우리 계정)
--                        mention       = 고객 글 본문에 @우리계정 을 쓴 게시물
--                        mention_comment = 댓글에 @우리계정 을 쓴 것
--                        story_mention = 고객 스토리에서 우리 계정을 언급한 것 (24시간 뒤 사라져서 파일을 바로 저장)

create table if not exists public.ig_watch_targets (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  active      boolean not null default true,
  kind        text not null default 'account',   -- account(경쟁 계정). 나중에 hashtag 도 여기에 넣을 예정
  value       text not null,                     -- 인스타 사용자 이름 (@ 없이, 예: royalcaninkorea)
  label       text not null default '',          -- 알아보기 쉬운 이름 (예: 로얄캐닌)
  last_ok_at  timestamptz,                       -- 마지막으로 잘 받아 온 때
  last_error  text,                              -- 못 받았으면 이유 (예: 계정 이름 틀림, 개인 계정)
  unique (kind, value)
);

create table if not exists public.ig_watch_accounts (
  username        text not null,
  day             date not null,                 -- 한국 날짜
  name            text,
  followers_count bigint,
  follows_count   bigint,
  media_count     bigint,
  updated_at      timestamptz not null default now(),
  primary key (username, day)
);

create table if not exists public.ig_watch_media (
  source         text not null,
  media_id       text not null,
  source_key     text,                           -- 경쟁 계정 이름 또는 언급된 우리 계정 이름
  username       text,                           -- 올린 사람 (경쟁 계정 / 태그·멘션한 고객)
  posted_at      timestamptz,
  kind           text,                           -- 피드 / 릴스 / 스토리 / 댓글
  media_type     text,
  caption        text,
  permalink      text,
  media_url      text,                           -- 인스타 원본 주소 (며칠 지나면 만료돼요)
  stored_path    text,                           -- 우리 저장소(ig-mentions)에 복사해 둔 파일 (태그·멘션·스토리만)
  like_count     bigint,                         -- 상대가 좋아요 수를 숨기면 빈칸
  comments_count bigint,
  first_seen     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (source, media_id)
);
create index if not exists ig_watch_media_time_idx on public.ig_watch_media (source, posted_at desc);

alter table public.ig_watch_targets enable row level security;
alter table public.ig_watch_accounts enable row level security;
alter table public.ig_watch_media enable row level security;

-- 태그·멘션·스토리 사진과 영상을 보관하는 비공개 저장소 (화면에는 잠깐 열리는 주소로만 보여 줘요)
insert into storage.buckets (id, name, public) values ('ig-mentions', 'ig-mentions', false)
on conflict (id) do nothing;

-- 경쟁 계정 초안(로얄캐닌 말고는 계정 이름 추측이라 확인 필요). 계정 이름이 틀리면 last_error 에 이유가 남아요 → Table Editor 에서 value 를 고치면 돼요
insert into public.ig_watch_targets (kind, value, label) values
  ('account', 'royalcaninkorea', '로얄캐닌'),
  ('account', 'hillspet_korea', '힐스'),
  ('account', 'orijen_acana_korea', '오리젠·아카나'),
  ('account', 'now_fresh_korea', '나우'),
  ('account', 'ziwipeak_korea', '지위픽'),
  ('account', 'therealpetfood', '하림펫푸드 더리얼'),
  ('account', 'naturalbalance_korea', '내추럴발란스'),
  ('account', 'instinct_korea', '인스팅트')
on conflict (kind, value) do nothing;

-- 하루 두 번(한국 시간 오전 7시·오후 7시 = UTC 22시·10시) 모으기 예약
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('ig-watch') where exists (select 1 from cron.job where jobname = 'ig-watch');
select cron.schedule('ig-watch', '0 10,22 * * *', $$
  select net.http_post(
    url := 'https://eiojasxqcgfhypzvgdzp.supabase.co/functions/v1/ig-watch?job=collect',
    headers := jsonb_build_object('x-watch-key', '여기에_IG_VERIFY_TOKEN', 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
