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
