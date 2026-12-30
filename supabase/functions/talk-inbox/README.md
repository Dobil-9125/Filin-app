# 톡톡 문의 받아 두기 (talk-inbox)

네이버 톡톡 **챗봇 API의 웹훅**으로 FILIN 스토어 톡톡에 들어온 고객 메시지와, 파트너센터에서 우리가 보낸 답(echo)을 받아 표에 넣어요.
"필린 재고 관리" 프로그램이 `?job=list` 로 읽어서 **답 안 한 문의**를 보여 줘요.

- 자동으로 답을 보내지 않아요. 웹훅에 빈 `200`만 돌려줘요.
- 답은 파트너센터에서 하거나, 프로그램에서 `?job=reply` 로 보낼 수 있어요. 프로그램에서 보낸 답은 톡톡에 **챗봇이 보낸 것**으로 남아서 파트너센터 "대기"에 남을 수 있어요(그러면 파트너센터에서 "상담 완료").
- 네이버 톡톡에는 **지난 대화를 꺼내 오는 API가 없어요.** 웹훅을 켠 뒤에 오는 메시지부터 모여요.
- 저장하는 것: 톡톡 고객 식별값(이름·번호 아님), 메시지 글(사진은 주소), 시간, 톡톡 버튼을 누른 상품 페이지 주소.
  고객이 글에 직접 쓴 전화번호·주소는 글 그대로 남아요. **30일 지나면 지워요**(`KEEP_DAYS`).

## 올리는 법 (서울 프로젝트)

1. SQL Editor 에서 `supabase/talk-inbox.sql` 실행.
2. Edge Functions → Secrets 에 두 값 넣기(아무 긴 글자): `TALK_HOOK_KEY`, `TALK_VIEW_KEY`.
3. Edge Functions → 새 함수 `talk-inbox` 에 `index.ts` 와 `parse.ts` 를 넣고(또는 둘을 한 파일로 합쳐) 배포. **Verify JWT 끄기.**
4. 스마트스토어센터에서 **쇼핑챗봇·AI FAQ를 쓰고 있으면 꺼야** 챗봇 API가 동작해요.
5. 톡톡 파트너센터(partner.talk.naver.com) → FILIN 계정 → 개발자도구 → 챗봇API 설정 → 신청·약관 동의.
   - Webhook "이벤트 받을 URL": `https://eiojasxqcgfhypzvgdzp.supabase.co/functions/v1/talk-inbox?k=<TALK_HOOK_KEY>` → 등록
   - Event 선택: `send`, `echo`, `open` 켜기 (`friend`, `leave` 는 꺼도 돼요)
   - **핸드오버 API 는 켜지 않아요.** 켜면 새 문의가 "챗봇 응대 중"으로 잡혀 파트너센터의 "대기 상담"에 안 뜰 수 있어요.
   - 프로그램에서 답을 보내려면 보내기 API "생성" → 그 값을 Secrets 의 `TALK_SEND_KEY` 에 넣기.
6. 휴대폰으로 FILIN 톡톡에 "테스트" 한 줄 보내고, 파트너센터에서 평소처럼 답이 되는지와 목록에 둘 다 뜨는지 확인.

## 읽는 법

`GET /functions/v1/talk-inbox?job=list&days=14` (헤더 `x-view-key: <TALK_VIEW_KEY>`, days 1~30)

```json
{ "ok": true, "days": 14, "keep_days": 30, "waiting": 1,
  "threads": [ { "user": "abcdef", "user_key": "...", "referer": "https://smartstore.naver.com/filin/products/123",
                 "last_at": "2026-12-29T02:25:19Z", "waiting": true,
                 "messages": [ { "dir": "in", "kind": "text", "text": "재고 있나요?", "at": "..." } ] } ] }
```
`waiting` = 마지막 말이 고객(답 기다리는 중). `dir`: in = 고객, out = 우리. `kind`: text / image(글 = 사진 주소) / composite / other.

## 답 보내기

`POST /functions/v1/talk-inbox?job=reply` (헤더 `x-view-key`, 본문 `{"user_key": "...", "text": "..."}`, 1000자까지)
→ `{"ok": true}` 또는 `{"ok": false, "error": "..."}` (400/403/500). 보낸 답은 echo 로 다시 들어와 목록에 `out` 으로 보여요.

### 바뀐 것만 읽기

`GET ...?job=list&days=14&after=<cursor>` — 앞선 응답의 `cursor` 를 넣으면 그 뒤로 메시지가 오거나 톡톡 누른 상품이 바뀐 대화만 `{ "partial": true, "cursor", "threads": [...] }` 로 줘요(대화마다 14일치 전체). 바뀐 게 없으면 `threads` 가 빈 배열이라 응답이 아주 작아요. `waiting` 은 빠지니 프로그램이 합친 목록으로 세요. `after` 없이 부르면 예전과 같아요(옛 프로그램용). 30일 지난 메시지 지우기는 전체 목록일 때만 해요.

### 고정 메뉴·버튼 자동 답

채팅방 고정 메뉴 4개(유통기한 확인·배송 문의·급여량·사료 바꾸기·상담원 연결)와 버튼별 답은 `parse.ts` 의 `MENU`·`AUTO` 에 있어요. 고객이 버튼을 누르면 서버가 정해진 답을 바로 보내요(유통기한 EXP 는 재고 프로그램이 답해요). 고객이 직접 쓴 글에는 자동으로 답하지 않아요.

- 켜기: `POST ?job=menu` (헤더 `x-view-key`, 본문 `{"on": true}`), 지우기: `{"on": false}`
- 목록에서 자동 답은 `auto: true`. 급여량·상담원 답은 `hold: true` 라서 사람이 답할 때까지 `waiting` 으로 남아요.
- 문구를 바꾸면 `AUTO` 의 문구로 echo 를 알아보므로, 바꾼 뒤 보낸 답부터 새 문구로 표시돼요.
