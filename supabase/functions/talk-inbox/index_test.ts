import { assertEquals } from "jsr:@std/assert@1";
import { AUTO, MENU, autoReply, markAuto, toRow } from "./parse.ts";

Deno.test("고객 메시지는 in, 상담원 답(echo)은 out, 나머지는 버림", () => {
  assertEquals(toRow({ event: "send", user: "u1", textContent: { text: "재고 있나요?" } }),
    { user_key: "u1", direction: "in", kind: "text", body: "재고 있나요?" });
  assertEquals(toRow({ event: "echo", echoedEvent: "send", user: "u1", textContent: { text: "네 있어요" } })?.direction, "out");
  assertEquals(toRow({ event: "send", user: "u1", imageContent: { imageUrl: "https://x/y.jpg" } })?.kind, "image");
  assertEquals(toRow({ event: "leave", user: "u1" }), null);
  assertEquals(toRow({ event: "echo", echoedEvent: "action", user: "u1" }), null);
  assertEquals(toRow({ event: "send", textContent: { text: "no user" } }), null);
});

Deno.test("버튼 자동 답과 echo 표시", () => {
  assertEquals(autoReply({ event: "send", user: "u", textContent: { text: "배송 문의", code: "SHIP" } }), AUTO.SHIP.text);
  assertEquals(autoReply({ event: "send", user: "u", textContent: { text: "유통기한 확인", code: "EXP" } }), null);
  assertEquals(autoReply({ event: "send", user: "u", textContent: { text: "그냥 글" } }), null);
  const echo = (t: string) => markAuto(toRow({ event: "echo", echoedEvent: "send", user: "u", textContent: { text: t } })!).kind;
  assertEquals(echo(AUTO.SHIP.text), "auto");
  assertEquals(echo(AUTO.AGENT.text), "auto_hold");
  assertEquals(echo("사람이 쓴 답"), "text");
  assertEquals(MENU.length, 4);
  for (const m of MENU) assertEquals(Array.from(m.data.title).length <= 20, true);
});
