-- FILIN 인스타 예약 올리기 표 SQL: 카드뉴스(그림 여러 장 + 본문 글)를 정해 둔 시각에 자동으로 올려요.
-- Supabase(서울 프로젝트) 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고,
-- 맨 아래 '여기에_IG_VERIFY_TOKEN' 을 Edge Function Secrets 의 IG_VERIFY_TOKEN 값으로 바꾼 뒤 Run 을 누르세요.
-- 다시 실행해도 문제없게 만들었어요.
--
-- 흐름: 클로드가 그 주 3편을 '확인 전'(draft)으로 넣어요 → 요셉님이 posts.html 에서 보고 '승인'을 누르면 approved
--       → 10분마다 도는 예약이 시각이 된 approved 글만 올려요(published). 승인 안 한 글은 절대 안 올라가요.
--
--  status : draft(확인 전) / approved(승인, 올릴 차례 기다림) / publishing(올리는 중) / published(올림)
--           failed(실패, 이유는 error) / missed(예정 시각을 6시간 넘게 지나서 안 올림)

create table if not exists public.ig_posts (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  account       text not null,                   -- 올릴 인스타 계정 (사용자 이름, 예: filin.official). ig_dm_accounts 의 토큰을 써요
  title         text not null default '',        -- 알아보기 쉬운 이름 (예: 월 저장해 두세요 · 겨울 산책 체크리스트)
  scheduled_at  timestamptz not null,            -- 올릴 시각
  caption       text not null default '',        -- 본문 글 + 해시태그 (2,200자, 해시태그 30개까지)
  images        text[] not null,                 -- 저장소 ig-posts 안의 그림 경로, 넘기는 순서대로 (JPEG, 1~10장)
  status        text not null default 'draft' check (status in ('draft','approved','publishing','published','failed','missed')),
  approved_at   timestamptz,
  published_at  timestamptz,
  media_id      text,                            -- 올린 뒤 인스타 게시물 번호
  permalink     text,                            -- 올린 뒤 게시물 주소
  error         text
);
alter table public.ig_posts add column if not exists alt_text text not null default '';  -- 대체 텍스트 (사진 한 장 게시물에만 올라가요)
create index if not exists ig_posts_due_idx on public.ig_posts (status, scheduled_at);
alter table public.ig_posts enable row level security;   -- 앱·웹에서 직접 못 읽게 잠가요. 서버만 관리자 키로 써요

-- 카드 그림 보관(비공개). 올릴 때 메타에 1시간짜리 주소를 줘요
insert into storage.buckets (id, name, public) values ('ig-posts', 'ig-posts', false)
on conflict (id) do nothing;

-- 10분마다 올릴 차례가 된 승인 글 올리기
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('ig-post') where exists (select 1 from cron.job where jobname = 'ig-post');
select cron.schedule('ig-post', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://eiojasxqcgfhypzvgdzp.supabase.co/functions/v1/ig-post?job=publish',
    headers := jsonb_build_object('x-post-key', '여기에_IG_VERIFY_TOKEN', 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
