// FILIN 인스타 지켜보기: 경쟁 계정의 팔로워 수·최근 게시물, 고객이 우리 계정을 태그한 게시물을 하루 두 번 모아요.
// 글·댓글 멘션과 스토리 멘션은 메타가 알림으로 보내 줘서 ig-dm 함수가 받아 같은 표(ig_watch_media)에 넣어요.
// 화면: watch.html (성과 화면과 같은 비밀번호). 표는 supabase/ig-watch.sql 로 만들어요.
//
// Edge Function Secrets (성과 정리와 같은 값):
//   IG_VERIFY_TOKEN   : 하루 두 번 부르는 예약(pg_cron)의 열쇠
//   INSIGHTS_VIEW_KEY : 화면 비밀번호
// "Verify JWT"(JWT 확인)는 꺼서 올려요.
//
// 부르는 법:
//   POST ?job=collect  (헤더 x-watch-key = IG_VERIFY_TOKEN)  → 모으기
//   GET  ?job=report   (헤더 x-view-key = INSIGHTS_VIEW_KEY) → 화면용 데이터
import { createClient } from "npm:@supabase/supabase-js@2.117.3";

const VERSION = "v23.0";
const hostFor = (t: string) => (t.startsWith("IG") ? "https://graph.instagram.com" : "https://graph.facebook.com") + "/" + VERSION;
const KST = 9 * 3600 * 1000;
const COMPETITOR_MEDIA = 12;  // 경쟁 계정마다 최근 게시물 몇 개를 볼지
const TAG_PAGES = 4;          // 태그된 게시물은 한 번에 최대 50개 × 이만큼
const REPORT_DAYS = 120;
const BUCKET = "ig-mentions";

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const COLLECT_KEY = Deno.env.get("IG_VERIFY_TOKEN") ?? "";
const VIEW_KEY = Deno.env.get("INSIGHTS_VIEW_KEY") ?? "";

// deno-lint-ignore no-explicit-any
type J = any;
type Acc = { access_token: string; ig_user_id: string; username: string };

async function graph(path: string, token: string): Promise<J> {
  const r = await fetch(`${hostFor(token)}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`graph ${r.status}: ${JSON.stringify(j?.error ?? j).slice(0, 300)}`);
  return j;
}

const kstDate = (ms: number) => new Date(ms + KST).toISOString().slice(0, 10);

// 이모지 반쪽·NUL 이 남으면 DB가 저장을 거부해요 (ig-insights 의 cleanText 와 같아요)
export function cleanText(s: unknown, max = 500): string {
  const chars = Array.from(String(s ?? "")).slice(0, max).join("");
  return chars.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g, "");
}

export function kindOf(m: J): string {
  const p = String(m?.media_product_type ?? "");
  if (p === "STORY") return "스토리";
  if (p === "REELS") return "릴스";
  return "피드";
}

// 고객 사진·영상을 우리 저장소에 복사해요 (인스타 주소는 며칠 뒤 만료돼서 후기로 다시 쓰려면 필요해요)
// 저장한 경로를 돌려줘요(실패하면 null). 영상인지는 받은 파일 종류로 알아요(onType)
async function storeCopy(url: string | undefined, path: string, onType?: (t: string) => void): Promise<string | null> {
  if (!url) return null;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    onType?.(r.headers.get("content-type") ?? "");
    const { error } = await db.storage.from(BUCKET).upload(path, await r.arrayBuffer(), {
      contentType: r.headers.get("content-type") ?? "application/octet-stream", upsert: true,
    });
    return error ? null : path;
  } catch { return null; }
}

// ---------- 경쟁 계정 ----------
const BD_MEDIA = "id,caption,like_count,comments_count,media_type,media_product_type,permalink,timestamp,media_url,thumbnail_url";

async function collectCompetitors(acc: Acc, now: number) {
  const { data: targets, error } = await db.from("ig_watch_targets").select("id, value").eq("kind", "account").eq("active", true);
  if (error) throw new Error(error.message);
  const out: J[] = [];
  for (const t of targets ?? []) {
    const name = String(t.value).replace(/^@/, "").trim();
    try {
      const j = await graph(`${acc.ig_user_id}?fields=business_discovery.username(${name}){username,name,followers_count,follows_count,media_count,media.limit(${COMPETITOR_MEDIA}){${BD_MEDIA}}}`, acc.access_token);
      const b = j.business_discovery ?? {};
      await db.from("ig_watch_accounts").upsert({
        username: b.username ?? name, day: kstDate(now), name: b.name ?? null, followers_count: b.followers_count ?? null,
        follows_count: b.follows_count ?? null, media_count: b.media_count ?? null, updated_at: new Date().toISOString(),
      });
      const rows = (b.media?.data ?? []).map((m: J) => ({
        source: "competitor", media_id: String(m.id), source_key: b.username ?? name, username: b.username ?? name,
        posted_at: m.timestamp ?? null, kind: kindOf(m), media_type: m.media_type ?? null, caption: cleanText(m.caption),
        permalink: m.permalink ?? null, media_url: m.thumbnail_url ?? m.media_url ?? null,
        like_count: m.like_count ?? null, comments_count: m.comments_count ?? null, updated_at: new Date().toISOString(),
      }));
      if (rows.length) {
        const { error: e2 } = await db.from("ig_watch_media").upsert(rows);
        if (e2) throw new Error("db " + e2.message);
      }
      await db.from("ig_watch_targets").update({ last_ok_at: new Date().toISOString(), last_error: null }).eq("id", t.id);
      out.push({ account: name, followers: b.followers_count, media: rows.length });
    } catch (e) {
      // 계정 이름이 틀렸거나 개인 계정이면 여기로 와요. 이유를 목록 표에 남겨요
      await db.from("ig_watch_targets").update({ last_error: String(e).slice(0, 300) }).eq("id", t.id);
      out.push({ account: name, error: String(e).slice(0, 200) });
    }
  }
  return out;
}

// ---------- 우리 계정을 태그한 게시물 ----------
const TAG_FIELDS = "id,username,caption,timestamp,permalink,media_type,media_product_type,media_url,like_count,comments_count";

async function collectTags(acc: Acc) {
  const { data: have } = await db.from("ig_watch_media").select("media_id, stored_path").eq("source", "tag").eq("source_key", acc.username).limit(5000);
  const stored = new Map((have ?? []).map((r: J) => [String(r.media_id), r.stored_path as string | null]));
  let path: string | null = `${acc.ig_user_id}/tags?fields=${TAG_FIELDS}&limit=50`;
  let n = 0, fresh = 0;
  for (let page = 0; path && page < TAG_PAGES; page++) {
    const j = await graph(path, acc.access_token);
    for (const m of j.data ?? []) {
      const id = String(m.id);
      let stored_path = stored.get(id) ?? null;
      if (!stored_path) { stored_path = await storeCopy(m.media_url, `tag/${acc.username}/${id}`); if (!stored.has(id)) fresh++; }
      const { error } = await db.from("ig_watch_media").upsert({
        source: "tag", media_id: id, source_key: acc.username, username: m.username ?? null, posted_at: m.timestamp ?? null,
        kind: kindOf(m), media_type: m.media_type ?? null, caption: cleanText(m.caption), permalink: m.permalink ?? null,
        media_url: m.media_url ?? null, stored_path, like_count: m.like_count ?? null, comments_count: m.comments_count ?? null,
        updated_at: new Date().toISOString(),
      });
      if (error) throw new Error("db " + error.message);
      n++;
    }
    const next: string | undefined = j?.paging?.next;
    path = next ? next.replace(/^https:\/\/graph\.(instagram|facebook)\.com\/v[\d.]+\//, "") : null;
  }
  return { account: acc.username, tagged: n, new: fresh };
}

async function collect() {
  const { data, error } = await db.from("ig_dm_accounts").select("access_token, ig_user_id, username, name")
    .eq("active", true).not("ig_user_id", "is", null).order("id");
  if (error) throw new Error(error.message);
  const accs = (data ?? []).map((a: J) => ({ ...a, username: a.username || a.name || a.ig_user_id })) as Acc[];
  if (!accs.length) return { error: "연결한 계정이 없어요" };
  const now = Date.now();
  const tags: J[] = [];
  for (const a of accs) {
    try { tags.push(await collectTags(a)); } catch (e) { tags.push({ account: a.username, error: String(e).slice(0, 300) }); }
  }
  // 경쟁 계정 조회는 첫 번째 연결 계정(토우)의 토큰으로 해요. 어느 계정으로 봐도 결과는 같아요
  const competitors = await collectCompetitors(accs[0], now);
  return { tags, competitors };
}

// ---------- 화면용 ----------
async function report() {
  const since = new Date(Date.now() - REPORT_DAYS * 86400000).toISOString();
  const [targets, daily, media, ours] = await Promise.all([
    db.from("ig_watch_targets").select("kind, value, label, active, last_ok_at, last_error").order("id"),
    db.from("ig_watch_accounts").select("username, day, name, followers_count, media_count").gte("day", since.slice(0, 10)).order("day"),
    db.from("ig_watch_media").select("source, media_id, source_key, username, posted_at, kind, media_type, caption, permalink, media_url, stored_path, like_count, comments_count, first_seen")
      .order("posted_at", { ascending: false }).limit(3000),
    db.from("ig_dm_accounts").select("name, username").eq("active", true).not("username", "is", null),
  ]);
  for (const r of [targets, daily, media, ours]) if (r.error) throw new Error(r.error.message);
  const rows = media.data ?? [];
  // 저장해 둔 고객 사진은 하루 동안만 열리는 주소로 보여 줘요
  const paths = rows.map((m: J) => m.stored_path).filter(Boolean);
  const signed = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + 100), 86400);
    for (const s of data ?? []) if (s.signedUrl && s.path) signed.set(s.path, s.signedUrl);
  }
  const out = rows.map((m: J) => ({ ...m, file_url: m.stored_path ? signed.get(m.stored_path) ?? null : null }));
  return { targets: targets.data, daily: daily.data, media: out, accounts: ours.data, generated_at: new Date().toISOString() };
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-view-key, content-type, authorization, apikey",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

Deno.serve(async (req) => {
  const job = new URL(req.url).searchParams.get("job");
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  if (job === "collect") {
    if (!COLLECT_KEY || req.headers.get("x-watch-key") !== COLLECT_KEY) return new Response("forbidden", { status: 403 });
    try { return Response.json({ ok: true, ...(await collect()) }); }
    catch (e) { console.error("collect", String(e)); return Response.json({ ok: false, error: String(e) }, { status: 500 }); }
  }

  if (job === "report") {
    if (!VIEW_KEY || req.headers.get("x-view-key") !== VIEW_KEY) {
      return Response.json({ ok: false, error: "비밀번호가 맞지 않아요" }, { status: 403, headers: CORS });
    }
    try { return Response.json({ ok: true, ...(await report()) }, { headers: CORS }); }
    catch (e) { return Response.json({ ok: false, error: String(e) }, { status: 500, headers: CORS }); }
  }

  return new Response("not found", { status: 404 });
});
