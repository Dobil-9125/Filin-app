// FILIN 인스타 예약 올리기: 승인된 카드뉴스(그림 여러 장 + 본문 글)를 정해 둔 시각에 메타 콘텐츠 게시 API로 올려요.
// 승인(approved)되지 않은 글은 절대 올리지 않아요. 표는 supabase/ig-post.sql, 확인 화면은 posts.html.
//
// Edge Function Secrets (다른 인스타 함수와 같은 값):
//   IG_VERIFY_TOKEN   : 10분 예약(pg_cron)과 클로드가 글을 넣을 때 쓰는 열쇠
//   INSIGHTS_VIEW_KEY : 확인 화면 비밀번호 (성과 화면과 같아요)
// "Verify JWT"(JWT 확인)는 꺼서 올려요. 토큰에 instagram_content_publish 권한이 있어야 해요.
//
// 부르는 법:
//   POST ?job=publish (x-post-key) → 시각이 된 승인 글 올리기 (10분마다)
//   POST ?job=add     (x-post-key) → 확인 전 글 넣기/바꾸기 {id?, account, title, scheduled_at, caption, alt_text?, images:[JPEG base64]}
//   GET  ?job=check   (x-post-key) → 새 계정 번호 채우기 + 계정마다 게시 권한·오늘 올린 수 확인 (아무것도 올리지 않아요)
//   GET  ?job=list    (x-view-key) → 화면용 목록
//   POST ?job=approve|hold|save (x-view-key) {id, title?, caption?, alt_text?, scheduled_at?}
import { createClient } from "npm:@supabase/supabase-js@2.117.3";

const VERSION = "v23.0";
const hostFor = (t: string) => (t.startsWith("IG") ? "https://graph.instagram.com" : "https://graph.facebook.com") + "/" + VERSION;
const BUCKET = "ig-posts";
const LATE_LIMIT_MS = 6 * 3600 * 1000; // 예정 시각보다 이만큼 넘게 늦으면 올리지 않고 missed 로 둬요 (서버가 멈췄다 살아난 경우)
const MAX_PER_RUN = 3;

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const POST_KEY = Deno.env.get("IG_VERIFY_TOKEN") ?? "";
const VIEW_KEY = Deno.env.get("INSIGHTS_VIEW_KEY") ?? "";

// deno-lint-ignore no-explicit-any
type J = any;
type Acc = { access_token: string; ig_user_id: string; username: string };

async function graph(path: string, token: string, form?: Record<string, string>): Promise<J> {
  const r = await fetch(`${hostFor(token)}/${path}`, {
    method: form ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}` },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`graph ${r.status}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`);
  return j;
}

async function account(username: string): Promise<Acc> {
  // active 는 자동 DM 켜고 끄는 칸이라 보지 않아요. 몽실 사원처럼 DM 없이 게시만 하는 계정은 active 를 꺼 둬요
  const { data, error } = await db.from("ig_dm_accounts").select("access_token, ig_user_id, username")
    .eq("username", username).not("ig_user_id", "is", null).limit(1);
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`연결된 계정이 없어요: ${username}`);
  return data[0] as Acc;
}

// 메타가 그림을 다 받아 갈 때까지 기다려요 (status_code: IN_PROGRESS → FINISHED, 실패면 ERROR/EXPIRED)
async function waitReady(id: string, token: string) {
  for (let i = 0; i < 20; i++) {
    const j = await graph(`${id}?fields=status_code,status`, token);
    if (j.status_code === "FINISHED") return;
    if (j.status_code === "ERROR" || j.status_code === "EXPIRED") throw new Error(`준비 실패 ${j.status_code}: ${j.status ?? ""}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("메타가 그림을 1분 안에 받아 가지 못했어요");
}

async function publishOne(p: J) {
  const acc = await account(p.account);
  const { data: signed, error } = await db.storage.from(BUCKET).createSignedUrls(p.images, 3600);
  if (error) throw new Error("그림 주소 " + error.message);
  const urls = (signed ?? []).map((s: J) => s.signedUrl as string);
  if (!urls.length || urls.some((u) => !u)) throw new Error("저장소에 없는 그림이 있어요");
  const me = acc.ig_user_id, tok = acc.access_token;

  let creation: string;
  if (urls.length === 1) {
    // alt_text(대체 텍스트)는 메타가 사진 한 장 게시물에만 받아요
    const form: Record<string, string> = { image_url: urls[0], caption: p.caption };
    if (p.alt_text) form.alt_text = p.alt_text;
    creation = (await graph(`${me}/media`, tok, form)).id;
  } else {
    const children: string[] = [];
    for (const u of urls) {
      const c = (await graph(`${me}/media`, tok, { image_url: u, is_carousel_item: "true" })).id;
      await waitReady(c, tok);
      children.push(c);
    }
    creation = (await graph(`${me}/media`, tok, { media_type: "CAROUSEL", children: children.join(","), caption: p.caption })).id;
  }
  await waitReady(creation, tok);
  const pub = await graph(`${me}/media_publish`, tok, { creation_id: creation });
  let permalink: string | null = null;
  try { permalink = (await graph(`${pub.id}?fields=permalink`, tok)).permalink ?? null; } catch { /* 주소는 못 받아도 올라간 건 맞아요 */ }
  return { media_id: String(pub.id), permalink };
}

async function publishDue() {
  const now = Date.now();
  const { data, error } = await db.from("ig_posts").select("*").eq("status", "approved")
    .lte("scheduled_at", new Date(now).toISOString()).order("scheduled_at").limit(MAX_PER_RUN);
  if (error) throw new Error(error.message);
  const out: J[] = [];
  for (const p of data ?? []) {
    if (now - Date.parse(p.scheduled_at) > LATE_LIMIT_MS) {
      await db.from("ig_posts").update({ status: "missed", updated_at: new Date().toISOString() }).eq("id", p.id).eq("status", "approved");
      out.push({ id: p.id, missed: true });
      continue;
    }
    // 두 예약이 겹쳐도 한 번만 올리게, approved 인 것만 publishing 으로 바꿔 잡아요
    const { data: got } = await db.from("ig_posts").update({ status: "publishing", updated_at: new Date().toISOString() })
      .eq("id", p.id).eq("status", "approved").select("id");
    if (!got?.length) continue;
    try {
      const r = await publishOne(p);
      await db.from("ig_posts").update({ status: "published", published_at: new Date().toISOString(), error: null, ...r, updated_at: new Date().toISOString() }).eq("id", p.id);
      out.push({ id: p.id, ...r });
    } catch (e) {
      console.error("publish", p.id, String(e));
      await db.from("ig_posts").update({ status: "failed", error: String(e).slice(0, 500), updated_at: new Date().toISOString() }).eq("id", p.id);
      out.push({ id: p.id, error: String(e).slice(0, 300) });
    }
  }
  return out;
}

// ---------- 확인 전 글 넣기 ----------
export function checkPost(b: J): string | null {
  if (!b?.account || !b?.scheduled_at || Number.isNaN(Date.parse(b.scheduled_at))) return "account·scheduled_at 이 필요해요";
  const cap = String(b.caption ?? "");
  if (Array.from(cap).length > 2200) return "본문이 2,200자를 넘어요";
  if ((cap.match(/#[^\s#]+/g) ?? []).length > 30) return "해시태그가 30개를 넘어요";
  if (Array.from(String(b.alt_text ?? "")).length > 1000) return "대체 텍스트가 1,000자를 넘어요";
  return null;
}
const isJpeg = (u: Uint8Array) => u.length > 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff;

async function add(b: J) {
  const bad = checkPost(b);
  if (bad) throw new Error(bad);
  const imgs: string[] = b.images ?? [];
  if (imgs.length < 1 || imgs.length > 10) throw new Error("그림은 1~10장이에요");
  const bytes = imgs.map((s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  if (!bytes.every(isJpeg)) throw new Error("그림은 JPEG 만 돼요 (메타 규칙)");
  if (b.id) {
    const { data } = await db.from("ig_posts").select("status").eq("id", b.id).single();
    if (data?.status !== "draft") throw new Error("확인 전(draft) 글만 바꿀 수 있어요");
  }
  const stamp = Date.now();
  const paths: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const path = `${b.account}/${stamp}_${i + 1}.jpg`;
    const { error } = await db.storage.from(BUCKET).upload(path, bytes[i], { contentType: "image/jpeg", upsert: true });
    if (error) throw new Error("저장 " + error.message);
    paths.push(path);
  }
  const row = { account: b.account, title: String(b.title ?? ""), scheduled_at: b.scheduled_at, caption: String(b.caption ?? ""), alt_text: String(b.alt_text ?? ""), images: paths, updated_at: new Date().toISOString() };
  const q = b.id ? db.from("ig_posts").update(row).eq("id", b.id) : db.from("ig_posts").insert({ ...row, status: "draft" });
  const { data, error } = await q.select("id").single();
  if (error) throw new Error(error.message);
  return { id: data.id, images: paths.length };
}

// 사용자 이름만 적어 넣은 줄(ig_user_id 비어 있음)의 계정 번호를 토큰으로 찾아 채워요.
// 토큰이 여러 계정을 볼 수 있어도 사용자 이름이 같은 계정에만 묶어서, 다른 계정에 올라가지 않게 해요.
// 자동 DM 과 달리 댓글·DM 알림 구독은 하지 않아요.
async function fillIds() {
  const { data } = await db.from("ig_dm_accounts").select("id, access_token, username").is("ig_user_id", null).not("username", "is", null);
  const out: J[] = [];
  for (const a of data ?? []) {
    try {
      let found: J[] = [];
      if (a.access_token.startsWith("IG")) {
        const j = await graph("me?fields=user_id,username", a.access_token);
        found = [{ id: j.user_id, username: j.username }];
      } else {
        const j = await graph("me/accounts?fields=instagram_business_account{id,username}&limit=100", a.access_token);
        found = (j.data ?? []).map((p: J) => p.instagram_business_account).filter(Boolean);
      }
      const hit = found.find((x) => x?.id && x.username === a.username);
      if (!hit) { out.push({ account: a.username, error: "이 토큰으로는 그 사용자 이름의 계정이 안 보여요" }); continue; }
      await db.from("ig_dm_accounts").update({ ig_user_id: String(hit.id) }).eq("id", a.id).is("ig_user_id", null);
      out.push({ account: a.username, ig_user_id: String(hit.id) });
    } catch (e) { out.push({ account: a.username, error: String(e).slice(0, 300) }); }
  }
  return out;
}

// 계정마다 게시 권한이 있는지만 봐요 (올리지 않아요)
async function check() {
  const filled = await fillIds();
  const { data } = await db.from("ig_dm_accounts").select("access_token, ig_user_id, username").not("ig_user_id", "is", null);
  const out: J[] = [];
  for (const a of (data ?? []) as Acc[]) {
    try { out.push({ account: a.username, ...(await graph(`${a.ig_user_id}/content_publishing_limit?fields=config,quota_usage`, a.access_token)) }); }
    catch (e) { out.push({ account: a.username, error: String(e).slice(0, 300) }); }
  }
  return { filled, accounts: out };
}

// ---------- 확인 화면 ----------
async function list() {
  const since = new Date(Date.now() - 45 * 86400000).toISOString();
  const { data, error } = await db.from("ig_posts").select("*").gte("scheduled_at", since).order("scheduled_at");
  if (error) throw new Error(error.message);
  const paths = (data ?? []).flatMap((p: J) => p.images);
  const signed = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const { data: s } = await db.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + 100), 86400);
    for (const x of s ?? []) if (x.signedUrl && x.path) signed.set(x.path, x.signedUrl);
  }
  return { posts: (data ?? []).map((p: J) => ({ ...p, image_urls: p.images.map((x: string) => signed.get(x) ?? null) })) };
}

async function act(job: string, b: J) {
  const id = Number(b?.id);
  const { data: p, error } = await db.from("ig_posts").select("*").eq("id", id).single();
  if (error || !p) throw new Error("글을 찾지 못했어요");
  const now = new Date().toISOString();
  if (job === "approve") {
    if (!["draft", "failed", "missed"].includes(p.status)) throw new Error("이미 승인했거나 올린 글이에요");
    if (Date.parse(p.scheduled_at) < Date.now() - 60000) throw new Error("예정 시각이 지났어요. 시각을 바꿔 저장한 뒤 승인해 주세요");
    await db.from("ig_posts").update({ status: "approved", approved_at: now, error: null, updated_at: now }).eq("id", id).eq("status", p.status);
  } else if (job === "hold") {
    if (p.status !== "approved") throw new Error("승인된 글만 보류할 수 있어요");
    await db.from("ig_posts").update({ status: "draft", approved_at: null, updated_at: now }).eq("id", id).eq("status", "approved");
  } else {
    if (!["draft", "failed", "missed"].includes(p.status)) throw new Error("승인된 글은 먼저 보류한 뒤 고쳐요");
    const next = { ...p, ...Object.fromEntries(["title", "caption", "alt_text", "scheduled_at"].filter((k) => b[k] !== undefined).map((k) => [k, b[k]])) };
    const bad = checkPost(next);
    if (bad) throw new Error(bad);
    await db.from("ig_posts").update({ title: next.title, caption: next.caption, alt_text: next.alt_text, scheduled_at: next.scheduled_at, updated_at: now }).eq("id", id);
  }
  return { id };
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-view-key, content-type, authorization, apikey",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

Deno.serve(async (req) => {
  const job = new URL(req.url).searchParams.get("job") ?? "";
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const run = async (f: () => Promise<J>, h: HeadersInit = {}) => {
    try { return Response.json({ ok: true, result: await f() }, { headers: h }); }
    catch (e) { console.error(job, String(e)); return Response.json({ ok: false, error: String(e) }, { status: 400, headers: h }); }
  };

  if (["publish", "add", "check"].includes(job)) {
    if (!POST_KEY || req.headers.get("x-post-key") !== POST_KEY) return new Response("forbidden", { status: 403 });
    if (job === "publish") return run(publishDue);
    if (job === "check") return run(check);
    return run(async () => add(await req.json()));
  }
  if (["list", "approve", "hold", "save"].includes(job)) {
    if (!VIEW_KEY || req.headers.get("x-view-key") !== VIEW_KEY) {
      return Response.json({ ok: false, error: "비밀번호가 맞지 않아요" }, { status: 403, headers: CORS });
    }
    if (job === "list") return run(list, CORS);
    if (req.method !== "POST") return new Response("POST only", { status: 405, headers: CORS });
    return run(async () => act(job, await req.json()), CORS);
  }
  return new Response("not found", { status: 404 });
});
