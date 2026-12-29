// FILIN 톡톡 문의 받아 두기: 네이버 톡톡 챗봇 API 웹훅으로 고객 메시지와 상담원 답(echo)을 받아 표에 넣어요.
// 자동으로 답을 보내지 않아요(빈 200만 돌려줘요). 답은 지금처럼 톡톡 파트너센터에서 사람이 해요.
// "필린 재고 관리" 프로그램이 ?job=list 로 읽어서 답 안 한 문의를 보여 줘요.
// 표는 supabase/talk-inbox.sql 로 만들어요.
//
// Edge Function Secrets:
//   TALK_HOOK_KEY : 웹훅 주소 끝 ?k= 에 붙는 값 (네이버는 서명을 안 줘서 이걸로 우리 웹훅만 받아요)
//   TALK_VIEW_KEY : 프로그램이 읽을 때 쓰는 열쇠 (헤더 x-view-key)
// "Verify JWT"(JWT 확인)는 꺼서 올려요.
//
// 부르는 법:
//   POST ?k=TALK_HOOK_KEY                       → 톡톡 웹훅 (이벤트 send·echo·open)
//   GET  ?job=list&days=14 (헤더 x-view-key)     → 대화 목록 (최근 대화부터)
import { createClient } from "npm:@supabase/supabase-js@2.117.3";

const KEEP_DAYS = 30;   // 이보다 오래된 메시지는 지워요(개인정보 오래 안 남기기). 전체 기록은 파트너센터에 있어요
const MAX_TEXT = 2000;

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const HOOK_KEY = Deno.env.get("TALK_HOOK_KEY") ?? "";
const VIEW_KEY = Deno.env.get("TALK_VIEW_KEY") ?? "";

// deno-lint-ignore no-explicit-any
type J = any;
export type Row = { user_key: string; direction: "in" | "out"; kind: string; body: string };

// 이모지 반쪽·NUL 이 남으면 DB가 저장을 거부해요 (ig-watch 의 cleanText 와 같아요)
export function cleanText(s: unknown, max = MAX_TEXT): string {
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

async function onHook(ev: J) {
  if (ev?.event === "open") {
    // 어느 페이지(상품)에서 톡톡을 눌렀는지만 남겨요
    const user = String(ev.user ?? "");
    const ref = cleanText(ev.options?.referer ?? "", 500);
    if (user && ref && ev.options?.inflow === "button") {
      await db.from("talk_threads").upsert({ user_key: user, referer: ref, referer_at: new Date().toISOString() });
    }
    return;
  }
  const row = toRow(ev);
  if (!row) return;
  const { error } = await db.from("talk_messages").insert(row);
  if (error) console.error("insert", error.message);
}

async function list(days: number) {
  const now = Date.now();
  await db.from("talk_messages").delete().lt("created_at", new Date(now - KEEP_DAYS * 864e5).toISOString());
  const since = new Date(now - days * 864e5).toISOString();
  const { data: msgs, error } = await db.from("talk_messages")
    .select("user_key,direction,kind,body,created_at").gte("created_at", since).order("created_at").limit(5000);
  if (error) throw new Error(error.message);
  const keys = [...new Set((msgs ?? []).map((m) => m.user_key))];
  const { data: th } = keys.length
    ? await db.from("talk_threads").select("user_key,referer").in("user_key", keys)
    : { data: [] as J[] };
  const ref = new Map((th ?? []).map((t: J) => [t.user_key, t.referer]));
  const byUser = new Map<string, J>();
  for (const m of msgs ?? []) {
    let t = byUser.get(m.user_key);
    if (!t) byUser.set(m.user_key, t = { user: m.user_key.slice(0, 6), user_key: m.user_key, referer: ref.get(m.user_key) ?? null, messages: [] });
    t.messages.push({ dir: m.direction, kind: m.kind, text: m.body, at: m.created_at });
  }
  const threads = [...byUser.values()].map((t) => {
    const last = t.messages[t.messages.length - 1];
    return { ...t, last_at: last.at, waiting: last.dir === "in" }; // 마지막 말이 고객이면 답 기다리는 중
  }).sort((a, b) => (a.last_at < b.last_at ? 1 : -1));
  return { days, keep_days: KEEP_DAYS, waiting: threads.filter((t) => t.waiting).length, threads };
}

if (import.meta.main) Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "POST") {
    if (!HOOK_KEY || url.searchParams.get("k") !== HOOK_KEY) return new Response("forbidden", { status: 403 });
    try { await onHook(await req.json()); } catch (e) { console.error("hook", String(e)); }
    return new Response(null, { status: 200 }); // 빈 응답 = 챗봇은 아무 말도 안 해요
  }
  if (url.searchParams.get("job") === "list") {
    if (!VIEW_KEY || req.headers.get("x-view-key") !== VIEW_KEY) return Response.json({ ok: false, error: "열쇠가 맞지 않아요" }, { status: 403 });
    const days = Math.min(KEEP_DAYS, Math.max(1, Number(url.searchParams.get("days")) || 14));
    try { return Response.json({ ok: true, ...(await list(days)) }); }
    catch (e) { return Response.json({ ok: false, error: String(e) }, { status: 500 }); }
  }
  return new Response("not found", { status: 404 });
});
