// 톡톡 웹훅 이벤트를 저장할 메시지로 바꾸는 부분 (DB 없이 시험할 수 있게 따로 둠)
// deno-lint-ignore no-explicit-any
type J = any;
export type Row = { user_key: string; direction: "in" | "out"; kind: string; body: string };

// 이모지 반쪽·NUL 이 남으면 DB가 저장을 거부해요 (ig-watch 의 cleanText 와 같아요)
export function cleanText(s: unknown, max = 2000): string {
  const chars = Array.from(String(s ?? "")).slice(0, max).join("");
  return chars.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g, "");
}

// 웹훅 이벤트 하나를 저장할 메시지로 바꿔요. 저장할 게 없으면 null
export function toRow(ev: J): Row | null {
  const user = String(ev?.user ?? "");
  if (!user) return null;
  let direction: "in" | "out";
  if (ev.event === "send") direction = "in";                                  // 고객이 보낸 것
  else if (ev.event === "echo" && ev.echoedEvent === "send") direction = "out"; // 파트너센터에서 보낸 답
  else return null;
  if (ev.textContent) return { user_key: user, direction, kind: "text", body: cleanText(ev.textContent.text) };
  if (ev.imageContent) return { user_key: user, direction, kind: "image", body: cleanText(ev.imageContent.imageUrl, 500) };
  if (ev.compositeContent) {
    const c = ev.compositeContent.compositeList?.[0] ?? {};
    return { user_key: user, direction, kind: "composite", body: cleanText([c.title, c.description].filter(Boolean).join("\n")) };
  }
  return { user_key: user, direction, kind: "other", body: "" };
}

// 고정 메뉴(채팅방에 늘 떠 있는 버튼, 위쪽 4개까지). EXP 는 서버가 답하지 않고 재고 프로그램이 창고 자료로 답해요.
export const MENU = [
  { type: "TEXT", data: { title: "유통기한 확인", code: "EXP" } },
  { type: "TEXT", data: { title: "배송 문의", code: "SHIP" } },
  { type: "NESTED", data: { title: "급여량·사료 바꾸기", menus: [
    { type: "TEXT", data: { title: "급여량", code: "FEED_AMT" } },
    { type: "TEXT", data: { title: "바꾸는 법", code: "FEED_SWITCH" } },
    { type: "TEXT", data: { title: "보관법", code: "FEED_STORE" } },
  ] } },
  { type: "TEXT", data: { title: "상담원 연결", code: "AGENT" } },
];

// 버튼을 누르면 서버가 바로 보내는 답(요셉 확인 2026-12-30). hold 는 사람이 이어서 답해야 해서 "답할 것"에 남겨요.
export const AUTO: Record<string, { text: string; hold?: boolean }> = {
  SHIP: { text: "월~토요일 오후 4시 이전에 주문하시면 당일 출고됩니다(공휴일 제외). CJ대한통운으로 보내 드립니다. 대부분 무료배송이고(퓨어비타 캣은 3,000원), 제주는 3,000원, 그 외 도서산간은 5,000원이 추가됩니다." },
  FEED_AMT: { text: "상품마다 급여량이 달라요. 아이 체중과 나이를 알려 주시면 그 상품 급여표로 알려 드릴게요.", hold: true },
  FEED_SWITCH: { text: "7~10일 동안 기존 사료에 새 사료를 조금씩 늘려 섞어 주세요. 변이 묽어지면 속도를 늦춰 주세요." },
  FEED_STORE: { text: "서늘하고 건조한 곳에 두고, 원래 봉투째 입구를 꼭 닫아 주세요. 뜯은 뒤에는 가능한 빨리 먹여 주세요." },
  AGENT: { text: "상담원에게 전달했어요. 확인하는 대로 순서대로 답해 드릴게요.", hold: true },
};

// 서버 자동 답이 echo 로 돌아오면 문구로 알아봐서 kind 를 auto / auto_hold 로 저장해요(표를 안 바꾸려고)
const AUTO_KIND = new Map(Object.values(AUTO).map((a) => [a.text, a.hold ? "auto_hold" : "auto"]));
export function markAuto(row: Row): Row {
  if (row.direction === "out" && row.kind === "text") row.kind = AUTO_KIND.get(row.body) ?? "text";
  return row;
}

// 고객이 누른 버튼에 서버가 보낼 답. 없으면 null
export function autoReply(ev: J): string | null {
  return ev?.event === "send" ? AUTO[ev.textContent?.code ?? ""]?.text ?? null : null;
}
