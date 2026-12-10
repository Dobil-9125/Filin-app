# 인스타 지켜보기 (ig-watch)

화면: `watch.html` (https://dobil-9125.github.io/Filin-app/watch.html, 성과 화면과 같은 비밀번호)

- **경쟁 계정**: `ig_watch_targets` 표에 넣은 계정의 팔로워 수(하루 한 줄)와 최근 게시물 12개(좋아요·댓글)를 하루 두 번 받아요.
  인스타 Business Discovery API라 비즈니스·크리에이터 계정만 볼 수 있어요. 조회수·저장 수는 안 줘요. 좋아요를 숨긴 글은 빈칸이에요.
- **사진 태그**: 고객이 사진에 우리 계정(`ig_dm_accounts` 의 계정마다)을 태그한 게시물을 하루 두 번 읽어 와요(`/{id}/tags`).
- **글·댓글 멘션, 스토리 멘션**: 인스타가 알림을 보내 줄 때 `ig-dm` 함수가 받아 같은 표에 넣어요.
  - 글·댓글 멘션 = 웹훅 필드 `mentions`, 스토리 멘션 = 웹훅 필드 `messages` 로 오는 `story_mention` DM.
- 고객 사진·영상은 비공개 저장소 `ig-mentions` 에 복사해 둬요(인스타 주소는 며칠 뒤 만료, 스토리는 24시간 뒤 사라짐).
- 비공개 계정 글은 어떤 방법으로도 모이지 않아요.

## 올리는 법

1. SQL Editor 에서 `supabase/ig-watch.sql` 실행 (맨 아래 `여기에_IG_VERIFY_TOKEN` 을 실제 값으로 바꿔서).
2. Edge Functions → 새 함수 `ig-watch` 에 `index.ts` 붙여 넣고 배포. **Verify JWT 끄기.** Secrets 는 성과 정리와 같은 것을 그대로 써요.
3. `ig-dm` 함수도 새 `index.ts` 로 다시 배포(멘션·스토리 멘션 받기).
4. 메타 개발자 앱 → 웹훅(Instagram) → 필드 `mentions` 구독 켜기. (`messages` 는 이미 켜져 있음)
5. 경쟁 계정 목록은 Table Editor → `ig_watch_targets` 에서 고쳐요. 틀린 이름은 `last_error` 에 이유가 남아요.

## 해시태그(나중에)

해시태그 검색은 메타 앱 검수("Instagram Public Content Access")와 사업자 인증이 있어야 열려요. 7일에 서로 다른 해시태그 30개까지.
통과하면 `ig_watch_targets` 에 `kind = 'hashtag'` 줄을 넣는 방식으로 이 함수에 붙일 예정이에요.
