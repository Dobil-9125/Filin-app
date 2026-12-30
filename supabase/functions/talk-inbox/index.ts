// FILIN 톡톡 문의 받아 두기: 네이버 톡톡 챗봇 API 웹훅으로 고객 메시지와 상담원 답(echo)을 받아 표에 넣어요.
// 자동으로 답을 보내지 않아요(빈 200만 돌려줘요). 답은 지금처럼 톡톡 파트너센터에서 사람이 해요.
// "필린 재고 관리" 프로그램이 ?job=list 로 읽어서 답 안 한 문의를 보여 줘요.
// 표는 supabase/talk-inbox.sql 로 만들어요.
//
// Edge Function Secrets:
//   TALK_HOOK_KEY : 웹훅 주소 끝 ?k= 에 붙는 값 (네이버는 서명을 안 줘서 이걸로 우리 웹훅만 받아요)
//   TALK_VIEW_KEY : 프로그램이 읽고 답할 때 쓰는 열쇠 (헤더 x-view-key)
//   TALK_SEND_KEY : 톡톡 파트너센터 "보내기 API" Authorization 값 (프로그램에서 답 보낼 때만 필요)
// "Verify JWT"(JWT 확인)는 꺼서 올려요.
//
// 부르는 법:
//   POST ?k=TALK_HOOK_KEY                       → 톡톡 웹훅 (이벤트 send·echo·open)
//   GET  ?job=list&days=14 (헤더 x-view-key)     → 대화 목록 (최근 대화부터)
//   GET  ?job=list&days=14&after=<cursor>         → 그 뒤로 바뀐 대화만 (partial:true). 안 바뀌었으면 threads 가 빈 배열
//        cursor 는 응답의 cursor 값. 늦게 들어온 메시지를 놓치지 않게 5초 겹쳐서 봐요
//   POST ?job=reply (헤더 x-view-key, 본문 {"user_key","text"}) → 고객에게 답 보내기 (톡톡에는 챗봇이 보낸 것으로 남아요)
//        보낸 답은 톡톡이 echo 로 다시 알려 줘서 목록에 out 으로 들어와요
import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { cleanText, toRow } from "./parse.ts";

const KEEP_DAYS = 30;   // 이보다 오래된 메시지는 지워요(개인정보 오래 안 남기기). 전체 기록은 파트너센터에 있어요

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const HOOK_KEY = Deno.env.get("TALK_HOOK_KEY") ?? "";
const VIEW_KEY = Deno.env.get("TALK_VIEW_KEY") ?? "";
const SEND_KEY = Deno.env.get("TALK_SEND_KEY") ?? "";
const MAX_REPLY = 1000;

// deno-lint-ignore no-explicit-any
type J = any;

async function onHook(ev: J) {
  if (ev?.event === "open") {
    // 어느 상품 페이지에서 톡톡을 눌렀는지만 남겨요
    const user = String(ev.user ?? "");
    const ref = cleanText(ev.options?.referer ?? "", 500);
    if (user && ref.includes("/products/") && ev.options?.inflow === "button") { // 알림(push) 등 상품 아닌 곳은 덮어쓰지 않아요
      await db.from("talk_threads").upsert({ user_key: user, referer: ref, referer_at: new Date().toISOString() });
    }
    return;
  }
  const row = toRow(ev);
  if (!row) return;
  const { error } = await db.from("talk_messages").insert(row);
  if (error) console.error("insert", error.message);
}

const OVERLAP_MS = 5000;

// 그 뒤로 메시지가 오거나 톡톡 누른 상품이 바뀐 고객만 골라요. 아무것도 없으면 빈 배열.
async function changedKeys(after: string): Promise<string[]> {
  const from = new Date(Date.parse(after) - OVERLAP_MS).toISOString();
  const [{ data: m, error }, { data: t }] = await Promise.all([
    db.from("talk_messages").select("user_key").gt("created_at", from).limit(1000),
    db.from("talk_threads").select("user_key").gt("referer_at", from).limit(1000),
  ]);
  if (error) throw new Error(error.message);
  return [...new Set([...(m ?? []), ...(t ?? [])].map((x: J) => x.user_key))];
}

async function list(days: number, after = "") {
  const now = Date.now();
  const cursor = new Date(now).toISOString();
  let keys: string[] | null = null;
  if (after && !isNaN(Date.parse(after))) {
    keys = await changedKeys(after);
    if (!keys.length) return { days, keep_days: KEEP_DAYS, partial: true, cursor, threads: [] };
  } else {
    await db.from("talk_messages").delete().lt("created_at", new Date(now - KEEP_DAYS * 864e5).toISOString());
  }
  const since = new Date(now - days * 864e5).toISOString();
  let q = db.from("talk_messages").select("user_key,direction,kind,body,created_at").gte("created_at", since);
  if (keys) q = q.in("user_key", keys);
  const { data: msgs, error } = await q.order("created_at").limit(5000);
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
  if (keys) return { days, keep_days: KEEP_DAYS, partial: true, cursor, threads };
  return { days, keep_days: KEEP_DAYS, cursor, waiting: threads.filter((t) => t.waiting).length, threads };
}

async function reply(body: J) {
  const user = String(body?.user_key ?? "");
  const text = String(body?.text ?? "").trim();
  if (!user || !text) return { ok: false, error: "받는 사람이나 내용이 비어 있어요" };
  if (Array.from(text).length > MAX_REPLY) return { ok: false, error: `답은 ${MAX_REPLY}자까지 보낼 수 있어요` };
  if (!SEND_KEY) return { ok: false, error: "보내기 키(TALK_SEND_KEY)가 아직 없어요" };
  const r = await fetch("https://gw.talk.naver.com/chatbot/v1/event", {
    method: "POST",
    headers: { "Content-Type": "application/json;charset=UTF-8", Authorization: SEND_KEY },
    body: JSON.stringify({ event: "send", user, textContent: { text } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success !== true) return { ok: false, error: `톡톡이 받지 않았어요 (${r.status} ${j.resultCode ?? ""} ${j.resultMessage ?? ""})`.trim() };
  return { ok: true };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "POST" && url.searchParams.get("job") === "reply") {
    if (!VIEW_KEY || req.headers.get("x-view-key") !== VIEW_KEY) return Response.json({ ok: false, error: "열쇠가 맞지 않아요" }, { status: 403 });
    try { const res = await reply(await req.json()); return Response.json(res, { status: res.ok ? 200 : 400 }); }
    catch (e) { return Response.json({ ok: false, error: String(e) }, { status: 500 }); }
  }
  if (req.method === "POST") {
    if (!HOOK_KEY || url.searchParams.get("k") !== HOOK_KEY) return new Response("forbidden", { status: 403 });
    try { await onHook(await req.json()); } catch (e) { console.error("hook", String(e)); }
    return new Response(null, { status: 200 }); // 빈 응답 = 챗봇은 아무 말도 안 해요
  }
  if (url.searchParams.get("job") === "list") {
    if (!VIEW_KEY || req.headers.get("x-view-key") !== VIEW_KEY) return Response.json({ ok: false, error: "열쇠가 맞지 않아요" }, { status: 403 });
    const days = Math.min(KEEP_DAYS, Math.max(1, Number(url.searchParams.get("days")) || 14));
    try { return Response.json({ ok: true, ...(await list(days, url.searchParams.get("after") ?? "")) }); }
    catch (e) { return Response.json({ ok: false, error: String(e) }, { status: 500 }); }
  }
  return new Response("not found", { status: 404 });
});
