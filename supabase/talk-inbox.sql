-- FILIN 톡톡 문의 받아 두기 표 SQL
-- Supabase(서울 프로젝트) 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고 Run. 다시 실행해도 문제없어요.
-- talk-inbox Edge Function 만 관리자 키로 써요. 앱·웹에서 직접 못 읽게 잠금장치(RLS)만 켜요.
-- 메시지는 30일 지나면 함수가 지워요(전체 기록은 톡톡 파트너센터에 남아 있어요).

create table if not exists public.talk_messages (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  user_key    text not null,               -- 톡톡이 주는 고객 식별값(이름·전화번호 아님)
  direction   text not null check (direction in ('in', 'out')),  -- in = 고객, out = 우리 상담원
  kind        text not null default 'text', -- text / image / composite / other
  body        text not null default ''
);
create index if not exists talk_messages_user_time on public.talk_messages (user_key, created_at);
create index if not exists talk_messages_time on public.talk_messages (created_at);

create table if not exists public.talk_threads (
  user_key    text primary key,
  referer     text,                        -- 마지막으로 톡톡 버튼을 누른 페이지(상품 주소)
  referer_at  timestamptz
);

alter table public.talk_messages enable row level security;
alter table public.talk_threads  enable row level security;
