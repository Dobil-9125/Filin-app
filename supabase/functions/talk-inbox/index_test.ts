import { assertEquals } from "jsr:@std/assert@1";
import { toRow } from "./index.ts";

Deno.test("고객 메시지는 in, 상담원 답(echo)은 out, 나머지는 버림", () => {
  assertEquals(toRow({ event: "send", user: "u1", textContent: { text: "재고 있나요?" } }),
    { user_key: "u1", direction: "in", kind: "text", body: "재고 있나요?" });
  assertEquals(toRow({ event: "echo", echoedEvent: "send", user: "u1", textContent: { text: "네 있어요" } })?.direction, "out");
  assertEquals(toRow({ event: "send", user: "u1", imageContent: { imageUrl: "https://x/y.jpg" } })?.kind, "image");
  assertEquals(toRow({ event: "leave", user: "u1" }), null);
  assertEquals(toRow({ event: "echo", echoedEvent: "action", user: "u1" }), null);
  assertEquals(toRow({ event: "send", textContent: { text: "no user" } }), null);
});
