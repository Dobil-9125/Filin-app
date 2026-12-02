# 인스타 성과 자동 정리 (ig-insights)

연결한 인스타 계정(자동 DM 의 `ig_dm_accounts` 표)의 성과 숫자를 하루 두 번(한국 시간 오전 6시·오후 6시) 받아 와 표에 쌓고,
성과 화면 `insights.html`(https://dobil-9125.github.io/Filin-app/insights.html)에서 주간 표로 보여 줘요. 엑셀로도 받을 수 있어요.

- 표 만들기와 예약: `supabase/ig-insights.sql`
- 모으는 숫자
  - 계정 주간 합계(월~일): 조회, 조회한 사람(도달), 도달·조회의 팔로워/비팔로워, 반응한 사람, 반응 합계, 좋아요, 댓글, 공유, 저장, 새 팔로우·언팔로우, 프로필 링크 누름
  - 게시물·릴스·스토리별(올린 지 60일까지 계속 새로 받음): 조회, 도달, 좋아요, 댓글, 저장, 공유, 반응 합계, 팔로우, 프로필 방문, 스토리 답장, 릴스 평균 시청 시간
  - 팔로워 수: 하루 한 줄 기록 → 주간 변화 계산
- 처음 돌 때 지난 8주 주간 합계를 거슬러 받아요(메타가 주는 만큼만).
- 팔로워/비팔로워 비율은 인스타 API가 계정 전체로만 줘요. 게시물별 비율은 없어요.
- 토큰에 인사이트 권한(`instagram_business_manage_insights`, 통합 로그인이면 `instagram_manage_insights`)이 있어야 해요.
- 없는 숫자(계정 종류·기간에 따라 메타가 안 주는 것)는 빈칸으로 두고, 이유는 `ig_insights_week.raw → errors` 와 `ig_insights_media.raw` 에 남겨요.

Secrets: `IG_VERIFY_TOKEN`(자동 DM 과 같은 값, 예약의 열쇠), `INSIGHTS_VIEW_KEY`(성과 화면 비밀번호). Verify JWT 는 꺼서 올려요.
