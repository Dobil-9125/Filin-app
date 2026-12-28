-- FILIN 인스타 댓글 자동 DM 표 SQL
-- Supabase(서울 프로젝트) 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고 Run 을 누르세요.
-- 한 번만 실행하면 돼요. (다시 실행해도 문제없게 만들었어요)
--
-- 표 3개를 만들어요. 셋 다 앱·웹에서는 읽거나 쓸 수 없고(잠금장치만 켜고 허용 규칙은 없음),
-- 서버(ig-dm Edge Function)만 관리자 키로 써요. 대시보드 Table Editor에서는 보이고 고칠 수 있어요.
--
--  ig_dm_rules    : 어떤 댓글에 어떤 DM을 보낼지 (키워드, 문구, 링크). 게시물마다 한 줄씩 넣어요.
--  ig_dm_log      : 보낸 기록. 같은 댓글에 두 번 보내지 않게 막고, 팔로우 확인 중인 사람을 기억해요.
--  ig_dm_accounts : 연결한 인스타 계정과 접속 토큰. 계정마다 한 줄. 토큰은 서버가 30일마다 스스로 새로 바꿔 둬요.
--                   계정을 추가할 때는 name 과 access_token 만 넣으면 돼요. 나머지는 서버가 채워요.

-- 1) 규칙 표
create table if not exists public.ig_dm_rules (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(),
  active          boolean not null default true,         -- 끄면 이 규칙으로는 보내지 않아요
  name            text not null default '',              -- 알아보기 쉬운 이름 (예: 산타 프롬프트)
  account         text,                                  -- 어느 인스타 계정에 쓸지 (사용자 이름, 예: filin.official). 비우면 연결한 모든 계정
  keywords        text[] not null,                       -- 댓글에 이 중 하나라도 들어 있으면 보내요 (띄어쓰기·대소문자 무시)
  media_id        text,                                  -- 비워 두면 모든 게시물, 넣으면 그 게시물 댓글에만
  require_follow  boolean not null default false,        -- 켜면 팔로우를 확인한 뒤에 링크를 보내요 (아래 설명)
  first_message   text not null,                         -- 댓글 단 사람에게 처음 가는 DM
  link_message    text not null default '',              -- 팔로우 확인 뒤 보내는 DM (require_follow 켰을 때만)
  not_following_message text not null default '',        -- 팔로우가 안 되어 있을 때 보내는 DM
  public_reply    text not null default ''               -- 댓글에 공개로 다는 짧은 답 (비우면 안 달아요)
);
-- require_follow 를 켜면 이렇게 돌아가요 (인스타 규칙상 댓글만으로는 팔로우 여부를 알 수 없어요):
--   1. 댓글 → first_message 를 보내요. 여기에 "팔로우하셨으면 '받기'라고 답장해 주세요"처럼 써요.
--   2. 그 사람이 DM에 아무 말이나 답장 → 서버가 팔로우 여부를 확인해요.
--   3. 팔로우 중이면 link_message, 아니면 not_following_message 를 보내요.
--      (팔로우 안 한 사람은 팔로우하고 다시 답장하면 링크를 받아요. 첫 댓글에서 7일 안까지)

alter table public.ig_dm_rules enable row level security;

-- 2) 보낸 기록 표
create table if not exists public.ig_dm_log (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  comment_id    text not null unique,     -- 같은 댓글엔 한 번만
  media_id      text,
  ig_account_id text,                     -- 댓글이 달린 우리 계정
  user_id       text not null,            -- 댓글 단 사람 (인스타 내부 번호)
  username      text,
  comment_text  text,
  rule_id       bigint references public.ig_dm_rules(id) on delete set null,
  status        text not null default 'sent',  -- sent(보냄) / waiting_follow(답장 기다림) / done(링크까지 보냄) / retry(잠시 뒤 다시 보냄) / failed(실패)
  error         text,
  done_at       timestamptz
);
create index if not exists ig_dm_log_user_idx on public.ig_dm_log (user_id, status);

alter table public.ig_dm_log enable row level security;

-- 3) 연결한 계정 표 (계정마다 한 줄)
create table if not exists public.ig_dm_accounts (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  name          text not null default '',      -- 알아보기 쉬운 이름 (예: 토우)
  access_token  text not null,                 -- 메타 개발자 앱에서 받은 토큰을 붙여 넣어요
  active        boolean not null default true, -- 끄면 이 계정으로는 보내지 않아요
  ig_user_id    text unique,                   -- 서버가 채워요 (인스타 계정 번호)
  username      text,                          -- 서버가 채워요 (인스타 사용자 이름)
  refreshed_at  timestamptz not null default now()
);
alter table public.ig_dm_accounts enable row level security;

-- 5) 실패한 첫 DM 다시 보내기용 칸. 이미 만든 표에도 더해져요.
alter table public.ig_dm_log add column if not exists attempts int not null default 0;          -- 보내 본 횟수
alter table public.ig_dm_log add column if not exists next_retry_at timestamptz;                -- 다음에 다시 보낼 때
create index if not exists ig_dm_log_retry_idx on public.ig_dm_log (status, next_retry_at);

-- 4) 버튼(빠른 답장) 글자. 채우면 팔로우 확인 DM 아래에 이 버튼이 달려요(최대 20자). 이미 만든 표에도 더해져요.
alter table public.ig_dm_rules add column if not exists button_label text not null default '';

-- 예시 규칙: 산타 프롬프트 게시물. 지금은 LinkDM으로 보내고 있어서 꺼 둔 상태(active=false)로 넣어요.
-- LinkDM을 끄고 이 서버로 옮길 때 Table Editor에서 active 를 true 로 바꾸면 돼요. (둘 다 켜면 DM이 두 번 가요)
insert into public.ig_dm_rules (active, name, account, keywords, require_follow, first_message, link_message, not_following_message, public_reply)
select false, '산타 프롬프트', 'filin.official', array['산타'], true,
  E'댓글 고마워요! 🎅\n팔로우하셨다면 이 DM에 "받기"라고 답장해 주세요. 산타 변신 프롬프트 링크를 바로 보내 드릴게요.',
  E'우리 집 댕냥이 산타 변신 프롬프트예요 🎁\nhttps://dobil-9125.github.io/Filin-app/santa.html\n\n아이 사진과 함께 ChatGPT나 Gemini에 붙여 넣어 주세요.',
  E'아직 팔로우가 안 되어 있어요. @filin.official 팔로우 후 다시 "받기"라고 답장해 주시면 링크를 보내 드릴게요!',
  'DM으로 보내 드렸어요 🎅'
where not exists (select 1 from public.ig_dm_rules where name = '산타 프롬프트');

-- 6) 사료 추천 DM과 추첨 응모용 칸 (2026-12-28). 이미 만든 표에도 더해져요.
alter table public.ig_dm_rules add column if not exists flow text not null default '';      -- 'recommend' 면 버튼 세 번(강아지/고양이 → 나이 → 고민)으로 사료 추천
alter table public.ig_dm_rules add column if not exists rec_brand text not null default ''; -- 추천할 브랜드. 비우면 FILIN 전체, 'tow' 면 토우만
alter table public.ig_dm_rules add column if not exists min_tags int not null default 0;    -- 댓글에 친구 @태그가 이만큼 있어야 DM (추첨 응모용)
alter table public.ig_dm_log add column if not exists answers text;                         -- 추천 질문에 고른 답 (예: dog|adult|tear)
-- status 에 quiz(추천 질문 중)가 더해져요. 추천이 끝나면 done.

-- 예시 규칙 3개. 모두 꺼 둔 상태(active=false)로 넣어요. 켤 때 Table Editor 에서 active 를 true 로.
-- 토우 계정: 토우 상품만 추천 / FILIN 계정: 전체 상품 추천 (기본값, rec_brand 로 바꿀 수 있어요)
insert into public.ig_dm_rules (active, name, account, keywords, flow, rec_brand, first_message, public_reply)
select false, '사료 추천 (토우)', 'tasteofthewild.kr', array['추천'], 'recommend', 'tow',
  E'안녕하세요, 토우예요 🐾\n우리 아이에게 맞는 토우 사료를 30초 만에 골라 드릴게요. 어떤 아이인가요?', 'DM으로 보내 드렸어요 💌'
where not exists (select 1 from public.ig_dm_rules where name = '사료 추천 (토우)');
insert into public.ig_dm_rules (active, name, account, keywords, flow, rec_brand, first_message, public_reply)
select false, '사료 추천 (FILIN)', 'filin.official', array['추천'], 'recommend', '',
  E'안녕하세요, FILIN 세리예요 🐾\n우리 아이에게 맞는 사료를 30초 만에 골라 드릴게요. 어떤 아이인가요?', 'DM으로 보내 드렸어요 💌'
where not exists (select 1 from public.ig_dm_rules where name = '사료 추천 (FILIN)');
-- 추첨 응모: 친구 2명 태그 댓글 → [응모 확인] 버튼 → 팔로우 확인되면 응모 확정(status=done).
-- ⚠️ 켜기 전에 media_id 에 추첨 게시물 번호를 꼭 넣으세요. 비워 두면 모든 게시물의 태그 댓글에 DM이 가요.
insert into public.ig_dm_rules (active, name, account, keywords, require_follow, min_tags, button_label, first_message, link_message, not_following_message, public_reply)
select false, '추첨 응모 (예시)', 'filin.official', array['@'], true, 2, '응모 확인',
  E'응모해 주셔서 고마워요! 🎁\n아래 [응모 확인] 버튼을 누르면 응모가 확정돼요.',
  E'응모 완료! 🎉\n당첨 발표는 0월 0일, 이 게시물과 스토리에서 해요. 당첨되시면 저희에게 DM 주세요.',
  E'아직 팔로우가 안 되어 있어요. @filin.official 팔로우 후 [응모 확인]을 다시 눌러 주세요!',
  'DM 확인해 주세요 🎁'
where not exists (select 1 from public.ig_dm_rules where name = '추첨 응모 (예시)');
