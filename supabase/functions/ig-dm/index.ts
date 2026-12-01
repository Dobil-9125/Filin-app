// FILIN 인스타 댓글 자동 DM: 인스타 게시물에 키워드 댓글이 달리면 댓글 단 사람에게 DM을 보내요.
// Supabase Edge Function (서울 프로젝트). 메타(인스타)가 댓글·DM이 올 때마다 이 주소로 알려 줘요(웹훅).
//
// Edge Function Secrets 에 넣을 값 (대시보드 → Edge Functions → Secrets):
//   META_APP_SECRET  : 메타 개발자 앱의 "앱 시크릿" (앱 설정 → 기본 설정). 알림이 진짜 메타에서 왔는지 확인용
//   IG_APP_SECRET    : (예전 Instagram 로그인 방식일 때만) "Instagram 앱 시크릿". 둘 중 하나만 넣어도 돼요
//   IG_VERIFY_TOKEN  : 아무 문자열이나 정해서 여기와 메타 웹훅 설정 화면에 똑같이 넣어요
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 Supabase가 자동으로 넣어 줘요.
//
// 이 함수는 메타가 로그인 없이 부르므로 "Verify JWT"(JWT 확인)를 꺼서 올려야 해요.
// 인스타 계정은 여러 개 연결할 수 있어요. 계정마다 ig_dm_accounts 표에 이름과 토큰을 한 줄씩 넣어요.
// 어떤 댓글에 무엇을 보낼지는 supabase/ig-dm.sql 의 ig_dm_rules 표에서 정해요.
import { createClient } from "npm:@supabase/supabase-js@2.117.3";

// 토큰 종류에 따라 주소가 달라요. "IG"로 시작하면 Instagram 로그인 토큰(graph.instagram.com, 60일),
// 그 밖(EAA…: 통합 로그인 시스템 사용자 토큰)은 graph.facebook.com 이고 만료되지 않아요.
const VERSION = "v23.0";
const isIgToken = (t: string) => t.startsWith("IG");
const hostFor = (t: string) => (isIgToken(t) ? "https://graph.instagram.com" : "https://graph.facebook.com") + "/" + VERSION;
const REFRESH_AFTER_DAYS = 30;  // 토큰은 60일짜리라 30일마다 새로 받아요
const FOLLOW_WINDOW_DAYS = 7;   // 첫 댓글 뒤 이 기간 안에 답장해야 링크를 보내요

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const APP_SECRETS = [Deno.env.get("META_APP_SECRET"), Deno.env.get("IG_APP_SECRET")].filter((x): x is string => !!x);
const VERIFY_TOKEN = Deno.env.get("IG_VERIFY_TOKEN") ?? "";

type Rule = {
  id: number; account: string | null; keywords: string[]; media_id: string | null; require_follow: boolean;
  first_message: string; link_message: string; not_following_message: string; public_reply: string;
};

// ---------- 계정과 토큰 ----------
type Account = { id: number; access_token: string; ig_user_id: string | null; username: string | null; refreshed_at: string };

async function graph(path: string, token: string, body?: unknown) {
  const r = await fetch(`${hostFor(token)}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`graph ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}

// 계정을 찾으면 번호·이름을 적고, 댓글·DM 알림을 받겠다고 메타에 등록해요(이미 돼 있어도 괜찮아요)
async function bindAccount(id: number, token: string, igUserId: string, username: string | null) {
  await db.from("ig_dm_accounts").update({ ig_user_id: igUserId, username }).eq("id", id);
  try { await graph(`${igUserId}/subscribed_apps?subscribed_fields=comments,messages`, token, {}); }
  catch (e) { console.error("subscribed_apps", igUserId, String(e)); }
}

// 새로 넣은 계정(번호가 아직 비어 있는 줄)의 번호와 사용자 이름을 채워요.
// igId 가 있으면(그 계정에서 알림이 왔을 때) 각 토큰으로 그 계정을 열어 보고, 열리는 토큰을 그 계정에 묶어요.
async function fillNewAccounts(igId?: string) {
  const { data } = await db.from("ig_dm_accounts").select("id, access_token").is("ig_user_id", null).eq("active", true);
  for (const a of data ?? []) {
    try {
      if (igId) {
        const j = await graph(`${igId}?fields=username`, a.access_token);
        await bindAccount(a.id, a.access_token, igId, j.username ?? null);
        return;
      }
      if (isIgToken(a.access_token)) {
        const j = await graph(`me?fields=user_id,username`, a.access_token);
        if (j.user_id) await bindAccount(a.id, a.access_token, String(j.user_id), j.username ?? null);
      }
    } catch (e) { console.error("account lookup", a.id, String(e).slice(0, 300)); }
  }
}

// 알림이 온 우리 계정(igId)의 토큰. Instagram 로그인 토큰이 오래됐으면 새 토큰으로 바꿔요
async function getAccount(igId: string): Promise<Account | null> {
  const find = async () =>
    (await db.from("ig_dm_accounts").select("id, access_token, ig_user_id, username, refreshed_at")
      .eq("ig_user_id", igId).eq("active", true).maybeSingle()).data as Account | null;
  let acc = await find();
  if (!acc) { await fillNewAccounts(igId); acc = await find(); }
  if (!acc) { console.error("no account for", igId); return null; }
  if (!isIgToken(acc.access_token)) return acc; // 시스템 사용자 토큰은 만료되지 않아요
  const ageDays = (Date.now() - new Date(acc.refreshed_at).getTime()) / 86400000;
  if (ageDays < REFRESH_AFTER_DAYS) return acc;
  try {
    const r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(acc.access_token)}`);
    const j = await r.json();
    if (r.ok && j.access_token) {
      await db.from("ig_dm_accounts").update({ access_token: j.access_token, refreshed_at: new Date().toISOString() }).eq("id", acc.id);
      return { ...acc, access_token: j.access_token };
    }
    console.error("token refresh failed", JSON.stringify(j));
  } catch (e) { console.error("token refresh error", String(e)); }
  return acc;
}

// ---------- 알림이 메타에서 왔는지 확인 ----------
async function validSignature(raw: string, header: string | null): Promise<boolean> {
  if (!APP_SECRETS.length || !header?.startsWith("sha256=")) return false;
  const given = header.slice(7);
  for (const secret of APP_SECRETS) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
    const hex = Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
    if (given.length !== hex.length) continue;
    let diff = 0;
    for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
    if (diff === 0) return true;
  }
  return false;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

// ---------- 댓글이 달렸을 때 ----------
// deno-lint-ignore no-explicit-any
async function onComment(igId: string, v: any) {
  const commentId = String(v?.id ?? "");
  const userId = String(v?.from?.id ?? "");
  const text = String(v?.text ?? "");
  const mediaId = v?.media?.id ? String(v.media.id) : null;
  if (!commentId || !userId || !text) return;
  if (userId === igId || v?.from?.self_ig_scoped_id) return; // 우리 계정이 단 댓글은 건너뛰어요

  const acc = await getAccount(igId);
  if (!acc) return;
  const { data: rules } = await db.from("ig_dm_rules").select("*").eq("active", true).order("id");
  const t = norm(text);
  const rule = (rules as Rule[] | null)?.find((r) =>
    (!r.account?.trim() || norm(r.account).replace(/^@/, "") === norm(acc.username ?? "")) &&
    (!r.media_id || r.media_id === mediaId) && r.keywords.some((k) => k.trim() && t.includes(norm(k)))
  );
  if (!rule) return;

  // 같은 사람이 같은 규칙으로 이미 받았으면(댓글을 여러 번 달아도) 다시 보내지 않아요
  const { data: before } = await db.from("ig_dm_log").select("id").eq("user_id", userId).eq("rule_id", rule.id)
    .neq("status", "failed").limit(1);
  if (before?.length) return;

  // 같은 댓글에는 한 번만 (메타가 같은 알림을 두 번 보내도 안전하게)
  const { error: dup } = await db.from("ig_dm_log").insert({
    comment_id: commentId, media_id: mediaId, ig_account_id: igId, user_id: userId, username: v?.from?.username ?? null,
    comment_text: text.slice(0, 500), rule_id: rule.id, status: rule.require_follow ? "waiting_follow" : "sent",
  });
  if (dup) return; // 이미 처리한 댓글

  try {
    const token = acc.access_token;
    // 댓글 단 사람에게 비공개 답장(DM). 인스타 규칙: 댓글 하나에 한 번, 댓글 뒤 7일 안
    await graph(`${igId}/messages`, token, { recipient: { comment_id: commentId }, message: { text: rule.first_message } });
    if (rule.public_reply.trim()) {
      await graph(`${commentId}/replies`, token, { message: rule.public_reply }).catch((e) => console.error("public reply", String(e)));
    }
  } catch (e) {
    await db.from("ig_dm_log").update({ status: "failed", error: String(e).slice(0, 500) }).eq("comment_id", commentId);
    console.error("private reply failed", String(e));
  }
}

// ---------- DM 답장이 왔을 때 (팔로우 확인 후 링크 보내기) ----------
// deno-lint-ignore no-explicit-any
async function onMessage(igId: string, m: any) {
  const sender = String(m?.sender?.id ?? "");
  if (!sender || sender === igId || m?.message?.is_echo || !m?.message) return;

  const since = new Date(Date.now() - FOLLOW_WINDOW_DAYS * 86400000).toISOString();
  const acc = await getAccount(igId);
  if (!acc) return;
  const token = acc.access_token;

  // 답장한 사람의 정보 (답장을 받은 뒤라 볼 수 있어요)
  // deno-lint-ignore no-explicit-any
  let profile: any = {};
  try { profile = await graph(`${sender}?fields=username,is_user_follow_business`, token); }
  catch (e) { console.error("profile", String(e)); }

  // 이 사람이 팔로우 확인을 기다리는 댓글 기록 찾기 (번호로, 안 맞으면 아이디로)
  let { data: rows } = await db.from("ig_dm_log").select("id, rule_id").eq("user_id", sender)
    .eq("ig_account_id", igId).eq("status", "waiting_follow").gte("created_at", since).order("created_at", { ascending: false }).limit(1);
  if (!rows?.length && profile.username) {
    ({ data: rows } = await db.from("ig_dm_log").select("id, rule_id").eq("username", profile.username)
      .eq("ig_account_id", igId).eq("status", "waiting_follow").gte("created_at", since).order("created_at", { ascending: false }).limit(1));
  }
  const row = rows?.[0];
  if (!row?.rule_id) return; // 기다리는 게 없으면 일반 DM이니 그냥 둬요 (사람이 직접 답해요)

  const { data: rule } = await db.from("ig_dm_rules").select("*").eq("id", row.rule_id).maybeSingle();
  if (!rule) return;

  const follows = profile.is_user_follow_business === true;
  const text = follows ? rule.link_message : rule.not_following_message;
  if (!text?.trim()) return;
  // 긴 글(예: 프롬프트 전문)은 인스타 한도에 맞게 여러 DM으로 나눠 차례로 보내요
  for (const part of splitMessage(text)) {
    await graph(`${igId}/messages`, token, { recipient: { id: sender }, message: { text: part } });
  }
  if (follows) await db.from("ig_dm_log").update({ status: "done", done_at: new Date().toISOString() }).eq("id", row.id);
}

// DM 한 통의 길이 한도(인스타는 약 1000바이트)에 맞게 글을 나눠요.
// 규칙 문구 안에 "===" 만 있는 줄을 넣으면 거기서 먼저 끊고, 그래도 길면 문단·줄·문장 단위로 끊어요.
const MAX_BYTES = 900;
const bytes = (s: string) => new TextEncoder().encode(s).length;
export function splitMessage(text: string): string[] {
  const out: string[] = [];
  for (const block of text.split(/\n[ \t]*===[ \t]*\n/)) {
    let rest = block.trim();
    while (rest && bytes(rest) > MAX_BYTES) {
      let cut = 0;
      for (const sep of ["\n\n", "\n", ". ", " "]) {
        let i = rest.lastIndexOf(sep);
        while (i > 0 && bytes(rest.slice(0, i + sep.length)) > MAX_BYTES) i = rest.lastIndexOf(sep, i - 1);
        if (i > 0) { cut = i + sep.length; break; }
      }
      if (!cut) { cut = 1; while (bytes(rest.slice(0, cut + 1)) <= MAX_BYTES) cut++; }
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

// deno-lint-ignore no-explicit-any
async function handle(payload: any) {
  for (const entry of payload?.entry ?? []) {
    const igId = String(entry?.id ?? "");
    for (const c of entry?.changes ?? []) {
      if (c?.field === "comments") await onComment(igId, c.value).catch((e) => console.error("comment", String(e)));
    }
    for (const m of entry?.messaging ?? []) {
      await onMessage(igId, m).catch((e) => console.error("message", String(e)));
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // 메타가 웹훅 주소를 처음 등록할 때 확인하러 와요
  if (req.method === "GET") {
    if (url.searchParams.get("hub.mode") === "subscribe" && VERIFY_TOKEN && url.searchParams.get("hub.verify_token") === VERIFY_TOKEN) {
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("method", { status: 405 });

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) {
    return new Response("bad signature", { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  // 메타에는 바로 "받았어요"라고 답하고, DM 보내기는 뒤에서 해요
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(handle(payload));
  else await handle(payload);
  return new Response("ok", { status: 200 });
});
