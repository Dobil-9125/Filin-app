// FILIN 인스타 성과 자동 정리: 연결한 인스타 계정의 성과 숫자를 하루 두 번 받아 와 표에 쌓고,
// 성과 화면(insights.html)이 물어보면 주간 표로 돌려줘요. Supabase Edge Function (서울 프로젝트).
//
// 계정과 토큰은 자동 DM 의 ig_dm_accounts 표를 그대로 써요. 표는 supabase/ig-insights.sql 로 만들어요.
// 토큰에 "인사이트" 권한(instagram_business_manage_insights 또는 instagram_manage_insights)이 있어야 숫자가 나와요.
//
// Edge Function Secrets:
//   IG_VERIFY_TOKEN     : 자동 DM 에 이미 넣은 값. 하루 두 번 부르는 예약(pg_cron)의 열쇠로 같이 써요
//   INSIGHTS_VIEW_KEY   : 성과 화면 비밀번호. 요셉님이 정해서 넣어요 (화면에서 이 값을 입력하면 표가 열려요)
// SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 Supabase가 자동으로 넣어 줘요.
// 이 함수도 "Verify JWT"(JWT 확인)를 꺼서 올려야 해요(예약과 화면이 열쇠로 직접 불러요).
//
// 부르는 법:
//   POST ?job=collect  (헤더 x-insights-key = IG_VERIFY_TOKEN)  → 숫자 모으기
//   GET  ?job=report   (헤더 x-view-key = INSIGHTS_VIEW_KEY)    → 화면용 표 데이터
import { createClient } from "npm:@supabase/supabase-js@2.117.3";

const VERSION = "v23.0";
const isIgToken = (t: string) => t.startsWith("IG");
const hostFor = (t: string) => (isIgToken(t) ? "https://graph.instagram.com" : "https://graph.facebook.com") + "/" + VERSION;
const KST = 9 * 3600 * 1000;
const MEDIA_DAYS = 60;        // 올린 지 이 기간 안의 게시물 숫자를 계속 새로 받아요
const OLD_PER_RUN = 25;       // 그보다 오래된 게시물은 처음 한 번만 받아요. 한 번 돌 때 계정마다 이만큼씩 (시간 초과 방지)
const BACKFILL_WEEKS = 8;     // 처음 돌 때 지난 몇 주를 거슬러 받을지 (메타가 주는 만큼만 채워져요)
const REPORT_DAYS = 120;      // 화면에 보여 줄 기간

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const COLLECT_KEY = Deno.env.get("IG_VERIFY_TOKEN") ?? "";
const VIEW_KEY = Deno.env.get("INSIGHTS_VIEW_KEY") ?? "";

class GraphError extends Error {
  constructor(msg: string, public status: number, public code: number | null) { super(msg); }
}

// deno-lint-ignore no-explicit-any
type J = any;

export async function graph(path: string, token: string): Promise<J> {
  const r = await fetch(`${hostFor(token)}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new GraphError(`graph ${r.status}: ${JSON.stringify(j).slice(0, 300)}`, r.status, j?.error?.code ?? null);
  return j;
}

// ---------- 날짜 (한국 시간 기준) ----------
const kstDate = (ms: number) => new Date(ms + KST).toISOString().slice(0, 10);
// 그 시각이 속한 주의 월요일 0시(한국 시간)를 UTC 밀리초로
export function weekStartMs(ms: number) {
  const d = new Date(ms + KST);
  const dow = (d.getUTCDay() + 6) % 7; // 월=0 … 일=6
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow) - KST;
}

// ---------- 인사이트 응답 읽기 ----------
// total_value 방식 응답에서 합계와 (있으면) 나눠 본 값들을 꺼내요
export function readTotals(j: J) {
  const out: Record<string, { value: number | null; parts: Record<string, number> }> = {};
  for (const m of j?.data ?? []) {
    const tv = m?.total_value;
    let value: number | null = typeof tv?.value === "number" ? tv.value : null;
    if (value === null && Array.isArray(m?.values)) {
      value = m.values.reduce((s: number, v: J) => s + (typeof v?.value === "number" ? v.value : 0), 0);
    }
    const parts: Record<string, number> = {};
    for (const b of tv?.breakdowns ?? []) {
      for (const r of b?.results ?? []) {
        const k = String(r?.dimension_values?.[0] ?? "");
        if (k) parts[k] = (parts[k] ?? 0) + (Number(r?.value) || 0);
      }
    }
    out[m.name] = { value, parts };
  }
  return out;
}

// 여러 숫자를 한 번에 물어보고, 하나라도 안 되면(그 계정·종류에 없는 숫자) 하나씩 다시 물어봐요
async function askMetrics(base: string, metrics: string[], token: string, extra = ""): Promise<{ data: J[]; errors: string[] }> {
  try {
    const j = await graph(`${base}metric=${metrics.join(",")}${extra}`, token);
    return { data: j.data ?? [], errors: [] };
  } catch (e) {
    if (e instanceof GraphError && (e.code === 10 || e.code === 190 || e.status === 403)) throw e; // 권한·토큰 문제는 바로 알려요
    const data: J[] = [], errors: string[] = [];
    for (const m of metrics) {
      try { data.push(...((await graph(`${base}metric=${m}${extra}`, token)).data ?? [])); }
      catch (e2) { errors.push(`${m}: ${String(e2).slice(0, 160)}`); }
    }
    return { data, errors };
  }
}

// ---------- 주간 합계 ----------
const WEEK_METRICS = ["views", "reach", "accounts_engaged", "total_interactions", "likes", "comments", "shares", "saves", "profile_links_taps"];

async function collectWeek(acc: Acc, startMs: number, endMs: number) {
  const since = Math.floor(startMs / 1000), until = Math.floor(endMs / 1000);
  const base = `${acc.ig_user_id}/insights?period=day&metric_type=total_value&since=${since}&until=${until}&`;
  const plain = await askMetrics(base, WEEK_METRICS, acc.access_token);
  const t = readTotals({ data: plain.data });
  const errors = [...plain.errors];

  // 팔로워 / 비팔로워로 나눠 보기 (메타 문서에 follow_type 과 follower_type 이 섞여 있어 둘 다 해 봐요)
  const split = async (metric: string) => {
    for (const dim of ["follow_type", "follower_type"]) {
      try {
        const j = await graph(`${base}metric=${metric}&breakdown=${dim}`, acc.access_token);
        const p = readTotals(j)[metric]?.parts ?? {};
        if (Object.keys(p).length) return p;
      } catch (e) { errors.push(`${metric}/${dim}: ${String(e).slice(0, 160)}`); }
    }
    return {} as Record<string, number>;
  };
  const reachP = await split("reach");
  const viewsP = await split("views");
  const followP = await split("follows_and_unfollows");

  const v = (k: string) => t[k]?.value ?? null;
  const row = {
    account: acc.username, week_start: kstDate(startMs),
    views: v("views"), views_follower: viewsP.FOLLOWER ?? null, views_nonfollower: viewsP.NON_FOLLOWER ?? null,
    reach: v("reach"), reach_follower: reachP.FOLLOWER ?? null, reach_nonfollower: reachP.NON_FOLLOWER ?? null,
    accounts_engaged: v("accounts_engaged"), total_interactions: v("total_interactions"),
    likes: v("likes"), comments: v("comments"), shares: v("shares"), saves: v("saves"),
    // follows_and_unfollows 는 FOLLOWER = 새로 팔로우, NON_FOLLOWER = 팔로우 끊음 으로 와요
    follows: followP.FOLLOWER ?? null, unfollows: followP.NON_FOLLOWER ?? null,
    profile_links_taps: v("profile_links_taps"),
    raw: { totals: t, reach: reachP, views: viewsP, follows: followP, errors: errors.slice(0, 20) },
    updated_at: new Date().toISOString(),
  };
  const { error } = await db.from("ig_insights_week").upsert(row);
  if (error) throw new Error("db week " + error.message);
  return errors;
}

// ---------- 게시물별 ----------
const FEED_METRICS = ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions", "follows", "profile_visits"];
const REELS_METRICS = ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions", "ig_reels_avg_watch_time"];
const STORY_METRICS = ["views", "reach", "shares", "replies", "total_interactions", "follows", "profile_visits"];

export function kindOf(m: J): string {
  const p = String(m?.media_product_type ?? "");
  if (p === "STORY") return "스토리";
  if (p === "REELS") return "릴스";
  return "피드";
}

// 글자 자르기·이모지 때문에 생기는 깨진 글자(짝 없는 이모지 반쪽, NUL)를 지워요.
// 이게 남아 있으면 DB가 "Empty or invalid json" 으로 저장을 거부해요
export function cleanText(s: unknown, max = 300): string {
  const chars = Array.from(String(s ?? "")).slice(0, max).join("");
  return chars.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g, "");
}

async function saveMedia(acc: Acc, m: J) {
  const kind = kindOf(m);
  const metrics = kind === "릴스" ? REELS_METRICS : kind === "스토리" ? STORY_METRICS : FEED_METRICS;
  const { data, errors } = await askMetrics(`${m.id}/insights?`, metrics, acc.access_token);
  const t = readTotals({ data });
  const v = (k: string) => t[k]?.value ?? null;
  const row = {
    media_id: String(m.id), account: acc.username, posted_at: m.timestamp ?? null, kind,
    media_type: m.media_type ?? null, caption: cleanText(m.caption), permalink: m.permalink ?? null,
    thumbnail: m.thumbnail_url ?? m.media_url ?? null,
    views: v("views"), reach: v("reach"),
    likes: v("likes") ?? m.like_count ?? null, comments: v("comments") ?? m.comments_count ?? null,
    saved: v("saved"), shares: v("shares"), total_interactions: v("total_interactions"),
    follows: v("follows"), profile_visits: v("profile_visits"), replies: v("replies"),
    avg_watch_ms: v("ig_reels_avg_watch_time"),
    raw: errors.length ? { errors: errors.slice(0, 10) } : null,
    updated_at: new Date().toISOString(),
  };
  // 스토리는 24시간이 지나면 숫자가 안 나와요. 이미 받아 둔 숫자를 빈 값으로 덮지 않게 해요
  if (kind === "스토리" && row.reach === null && row.views === null) return errors;
  const { error } = await db.from("ig_insights_media").upsert(row);
  if (error) throw new Error("db media " + error.message);
  return errors;
}

const MEDIA_FIELDS = "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count";

async function collectMedia(acc: Acc, now: number) {
  const errors: string[] = [];
  const cutoff = now - MEDIA_DAYS * 86400000;
  // 이미 받아 둔 게시물. 60일 지난 것은 숫자가 거의 안 바뀌니 처음 한 번만 받아요
  const { data: have, error: haveErr } = await db.from("ig_insights_media").select("media_id").eq("account", acc.username).limit(5000);
  if (haveErr) throw new Error("db media list " + haveErr.message);
  const saved = new Set((have ?? []).map((r: J) => String(r.media_id)));
  let path: string | null = `${acc.ig_user_id}/media?fields=${MEDIA_FIELDS}&limit=50`;
  let n = 0, oldLeft = OLD_PER_RUN;
  for (let page = 0; path && page < 40 && oldLeft > 0; page++) {
    const j = await graph(path, acc.access_token);
    for (const m of j.data ?? []) {
      const old = m.timestamp && new Date(m.timestamp).getTime() < cutoff;
      if (old && saved.has(String(m.id))) continue;
      if (old && oldLeft-- <= 0) break;
      // 게시물 하나가 실패해도 나머지는 계속 저장해요
      try { errors.push(...await saveMedia(acc, m)); n++; }
      catch (e) { errors.push(`media ${m.id}: ` + String(e).slice(0, 160)); }
    }
    const next: string | undefined = j?.paging?.next;
    path = next ? next.replace(/^https:\/\/graph\.(instagram|facebook)\.com\/v[\d.]+\//, "") : null;
  }
  try {
    const s = await graph(`${acc.ig_user_id}/stories?fields=${MEDIA_FIELDS}`, acc.access_token);
    for (const m of s.data ?? []) {
      try { errors.push(...await saveMedia(acc, { ...m, media_product_type: "STORY" })); n++; }
      catch (e) { errors.push(`story ${m.id}: ` + String(e).slice(0, 160)); }
    }
  } catch (e) { errors.push("stories: " + String(e).slice(0, 160)); }
  return { n, errors };
}

// ---------- 계정 하나 모으기 ----------
type Acc = { id: number; access_token: string; ig_user_id: string; username: string; name: string };

async function collectAccount(acc: Acc, now: number) {
  const out: J = { account: acc.username, errors: [] as string[] };
  // 팔로워 수 (오늘 한국 날짜로 한 줄)
  // 하나가 막혀도(권한 등) 나머지는 계속 모아요. 무엇이 막혔는지는 errors 에 남아요
  try {
    const me = await graph(`${acc.ig_user_id}?fields=followers_count,media_count,username`, acc.access_token);
    await db.from("ig_insights_followers").upsert({
      account: acc.username, day: kstDate(now), followers_count: me.followers_count ?? null,
      media_count: me.media_count ?? null, updated_at: new Date().toISOString(),
    });
    out.followers = me.followers_count;
  } catch (e) { out.errors.push("followers: " + String(e).slice(0, 200)); }

  // 주간 합계: 이번 주(지금까지)와 지난주. 처음이면 지난 몇 주도 거슬러 채워요
  const { count } = await db.from("ig_insights_week").select("week_start", { count: "exact", head: true }).eq("account", acc.username);
  const weeks = (count ?? 0) === 0 ? BACKFILL_WEEKS : 2;
  const thisWeek = weekStartMs(now);
  for (let i = 0; i < weeks; i++) {
    const start = thisWeek - i * 7 * 86400000;
    const end = i === 0 ? now : start + 7 * 86400000;
    try { out.errors.push(...await collectWeek(acc, start, end)); }
    catch (e) { out.errors.push(`week ${kstDate(start)}: ${String(e).slice(0, 200)}`); if (e instanceof GraphError && e.code === 10) break; }
  }
  try {
    const media = await collectMedia(acc, now);
    out.media = media.n;
    out.errors.push(...media.errors);
  } catch (e) { out.errors.push("media: " + String(e).slice(0, 200)); }
  out.errors = out.errors.slice(0, 30);
  return out;
}

async function collect() {
  const { data, error } = await db.from("ig_dm_accounts").select("id, access_token, ig_user_id, username, name")
    .eq("active", true).not("ig_user_id", "is", null);
  if (error) throw new Error(error.message);
  const now = Date.now();
  const results: J[] = [];
  for (const a of (data ?? []) as Acc[]) {
    if (!a.username) a.username = a.name || a.ig_user_id;
    try { results.push(await collectAccount(a, now)); }
    catch (e) { console.error("collect", a.username, String(e)); results.push({ account: a.username, error: String(e).slice(0, 300) }); }
  }
  return results;
}

// ---------- 화면용 데이터 ----------
async function report() {
  const since = new Date(Date.now() - REPORT_DAYS * 86400000).toISOString();
  const [acc, weeks, media, fol] = await Promise.all([
    db.from("ig_dm_accounts").select("name, username").eq("active", true).not("username", "is", null),
    db.from("ig_insights_week").select("*").gte("week_start", since.slice(0, 10)).order("week_start"),
    db.from("ig_insights_media").select("media_id, account, posted_at, kind, media_type, caption, permalink, thumbnail, views, reach, likes, comments, saved, shares, total_interactions, follows, profile_visits, replies, avg_watch_ms, updated_at")
      .order("posted_at", { ascending: false }).limit(3000), // 게시물은 기간 없이 전부
    db.from("ig_insights_followers").select("account, day, followers_count").gte("day", since.slice(0, 10)).order("day"),
  ]);
  for (const r of [acc, weeks, media, fol]) if (r.error) throw new Error(r.error.message);
  const weekRows = (weeks.data ?? []).map((w: J) => ({ ...w, errors: w.raw?.errors ?? [], raw: undefined }));
  return { accounts: acc.data, weeks: weekRows, media: media.data, followers: fol.data, generated_at: new Date().toISOString() };
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-view-key, content-type, authorization, apikey",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const job = url.searchParams.get("job");
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  if (job === "collect") {
    if (!COLLECT_KEY || req.headers.get("x-insights-key") !== COLLECT_KEY) return new Response("forbidden", { status: 403 });
    try { return Response.json({ ok: true, results: await collect() }); }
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
