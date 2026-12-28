-- 인스타 댓글 추첨 (2026-12-28)
-- 1) 처음 한 번: 이 파일 전체를 Supabase(서울) SQL Editor 에 붙여 넣고 Run.
-- 2) 마감 뒤 추첨: SQL Editor 에서  select * from public.ig_draw(규칙번호, 당첨인원);   예) select * from public.ig_draw(5, 3);
--    규칙번호는 ig_dm_rules 표의 id. 응모가 확정된 사람(버튼으로 팔로우 확인, 친구 태그 조건 통과) 중에서 한 사람 한 번씩 무작위로 뽑아요.
--    같은 규칙으로 다시 실행하면 새로 뽑지 않고 처음 결과를 그대로 보여 줘요(다시 뽑기 방지). 뽑은 시각은 ig_draws 표에 남아요.
--    정말 다시 뽑아야 하면 ig_draws 표에서 그 줄을 지우고 실행하세요(지운 기록은 남지 않으니 이유를 따로 적어 두세요).

create table if not exists public.ig_draws (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  rule_id    bigint not null unique references public.ig_dm_rules(id) on delete cascade,
  entries    int not null,      -- 추첨 때 응모 확정 인원
  winners    jsonb not null     -- [{username, user_id, comment_id, comment_text}]
);
alter table public.ig_draws enable row level security;  -- 앱·웹에서는 못 봐요. 대시보드에서만

create or replace function public.ig_draw(p_rule bigint, p_n int)
returns table (drawn_at timestamptz, entries int, username text, comment_text text)
language plpgsql as $$
begin
  if not exists (select 1 from public.ig_draws d where d.rule_id = p_rule) then
    insert into public.ig_draws (rule_id, entries, winners)
    select p_rule,
      (select count(distinct l.user_id) from public.ig_dm_log l where l.rule_id = p_rule and l.status = 'done'),
      coalesce(jsonb_agg(jsonb_build_object('username', w.username, 'user_id', w.user_id, 'comment_id', w.comment_id, 'comment_text', w.comment_text)), '[]'::jsonb)
    from (
      select * from (
        select distinct on (l.user_id) l.username, l.user_id, l.comment_id, l.comment_text
        from public.ig_dm_log l where l.rule_id = p_rule and l.status = 'done' order by l.user_id, l.created_at
      ) one_each order by random() limit p_n
    ) w;
  end if;
  return query
    select d.created_at, d.entries, x->>'username', x->>'comment_text'
    from public.ig_draws d, jsonb_array_elements(d.winners) x where d.rule_id = p_rule;
end $$;
revoke all on function public.ig_draw(bigint, int) from public, anon, authenticated;
