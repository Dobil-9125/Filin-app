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
const MAX_ATTEMPTS = 5;         // 실패한 첫 DM은 이만큼까지 다시 보내 봐요
const RETRY_MINUTES = 10;       // 다시 보내기 간격 (10분, 20분, 30분… 점점 늘려요)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const APP_SECRETS = [Deno.env.get("META_APP_SECRET"), Deno.env.get("IG_APP_SECRET")].filter((x): x is string => !!x);
const VERIFY_TOKEN = Deno.env.get("IG_VERIFY_TOKEN") ?? "";

type Rule = {
  id: number; account: string | null; keywords: string[]; media_id: string | null; require_follow: boolean;
  first_message: string; link_message: string; not_following_message: string; public_reply: string;
  button_label?: string | null;
  flow?: string | null;       // 'recommend' 이면 버튼 세 번으로 사료를 추천해요
  rec_brand?: string | null;  // 추천할 브랜드 (비우면 FILIN 전체, 'tow' 면 토우만)
  min_tags?: number | null;   // 댓글에 친구 @태그가 이만큼 있어야 DM을 보내요 (추첨 응모용)
};

// 버튼(빠른 답장)이 있으면 DM 아래에 달아요. 받는 사람이 누르면 그 글자로 답장한 것과 같아요.
function withButton(text: string, rule: Rule) {
  const label = rule.button_label?.trim();
  if (!label) return { text };
  return { text, quick_replies: [{ content_type: "text", title: label.slice(0, 20), payload: `IGDM_RULE_${rule.id}` }] };
}

// 버튼을 단 DM이 거절되면 버튼 없이 한 번 더 보내요 (글만이라도 가게)
async function sendDm(igId: string, token: string, recipient: Record<string, string>, text: string, rule: Rule) {
  const message = withButton(text, rule);
  try { return await graph(`${igId}/messages`, token, { recipient, message }); }
  catch (e) {
    if (!("quick_replies" in message)) throw e;
    console.error("button rejected, sending text only", String(e).slice(0, 300));
    return await graph(`${igId}/messages`, token, { recipient, message: { text } });
  }
}

// 댓글에 보내는 첫 DM. 추천 흐름이면 강아지/고양이 버튼, 팔로우 확인이면 규칙의 버튼을 달아요
async function firstDm(igId: string, token: string, commentId: string, rule: Rule) {
  if (rule.flow === "recommend") return await sendQuiz(igId, token, { comment_id: commentId }, rule.first_message, quizStep([]));
  return await sendDm(igId, token, { comment_id: commentId }, rule.first_message, rule.require_follow ? rule : { ...rule, button_label: null });
}
const statusAfterFirst = (rule: Rule) => rule.flow === "recommend" ? "quiz" : rule.require_follow ? "waiting_follow" : "sent";

// ---------- 사료 추천 (버튼 세 번: 강아지/고양이 → 나이 → 고민) ----------
// 답 표 RECS 는 맞춤추천 웹과 같은 규칙(js/catalog.js)으로 tools/dm_recs.js 가 만들어 아래에 넣어요.
// 버튼이 안 보이는 PC 인스타를 위해 글자로 답해도(예: "강아지", "3살", "눈물") 알아들어요.
type Opt = [value: string, label: string, words: string[]];
const SPECIES: Opt[] = [["dog", "🐶 강아지", ["강아지", "개", "댕", "멍", "dog"]], ["cat", "🐱 고양이", ["고양이", "냥", "캣", "cat"]]];
const AGES: Record<string, Opt[]> = {
  dog: [["puppy", "1살 미만", ["1살미만", "아기", "퍼피", "새끼", "개월"]], ["adult", "1~6살", ["1~6", "성견"]], ["senior", "7살 이상", ["7살이상", "노견", "시니어"]]],
  cat: [["kitten", "1살 미만", ["1살미만", "아기", "키튼", "새끼", "개월"]], ["adult", "1~9살", ["1~9", "성묘"]], ["senior", "10살 이상", ["10살이상", "노묘", "시니어"]]],
};
const WORRIES: Opt[] = [
  ["picky", "입이 짧아요", ["입이짧", "입짧", "기호", "안먹", "편식"]], ["tear", "눈물 자국", ["눈물"]],
  ["stool", "변 상태", ["변", "똥", "설사", "응가"]], ["allergy", "알러지 걱정", ["알러지", "알레르기", "가려"]],
  ["daily", "특별히 없어요", ["없", "괜찮", "기본"]],
];
const spWord = (sp: string) => sp === "cat" ? "고양이" : "강아지";
function quizStep(answers: string[]): { text: string; opts: Opt[] } {
  if (!answers.length) return { text: "", opts: SPECIES };
  if (answers.length === 1) return { text: `우리 ${spWord(answers[0])}는 몇 살이에요?`, opts: AGES[answers[0]] };
  return { text: "밥 먹을 때 가장 신경 쓰이는 게 뭐예요?", opts: WORRIES };
}
// 글자로 답한 것을 버튼 값으로 바꿔요. "3살"처럼 숫자로 말하면 나이 칸에 맞춰요
function readAnswer(text: string, answers: string[], opts: Opt[]): string | null {
  const t = norm(text);
  if (!t) return null;
  if (answers.length === 1) {
    if (t.includes("개월")) return opts[0][0];
    const n = t.match(/(\d+)살/) ?? t.match(/^(\d+)$/);
    if (n) { const age = Number(n[1]); return age < 1 ? opts[0][0] : age <= (answers[0] === "cat" ? 9 : 6) ? opts[1][0] : opts[2][0]; }
  }
  return opts.find((o) => o[2].some((w) => t.includes(norm(w))))?.[0] ?? null;
}
async function sendQuiz(igId: string, token: string, recipient: Record<string, string>, text: string, step: { opts: Opt[] }) {
  return await graph(`${igId}/messages`, token, { recipient, message: { text,
    quick_replies: step.opts.map(([v, label]) => ({ content_type: "text", title: label, payload: `REC:${v}` })) } });
}
// deno-lint-ignore no-explicit-any
async function onQuiz(igId: string, token: string, sender: string, row: { id: number; answers: string | null }, rule: Rule, m: any) {
  const answers = (row.answers ?? "").split("|").filter(Boolean);
  const step = quizStep(answers);
  const payload = String(m?.message?.quick_reply?.payload ?? "");
  const val = payload.startsWith("REC:") ? payload.slice(4) : readAnswer(String(m?.message?.text ?? ""), answers, step.opts);
  if (!val || !step.opts.some((o) => o[0] === val)) {
    // 못 알아들었거나 예전 버튼을 눌렀으면 지금 질문을 다시 보여 줘요
    await sendQuiz(igId, token, { id: sender }, `아래 버튼에서 골라 주세요 🙏\n${step.text || "어떤 아이인가요?"}`, step);
    return;
  }
  answers.push(val);
  if (answers.length < 3) {
    await db.from("ig_dm_log").update({ answers: answers.join("|") }).eq("id", row.id);
    // 강아지를 고르면 올리, 고양이면 세리 그림을 먼저 보내요. 그림이 안 가도 질문은 보내요
    if (answers.length === 1) await sendImage(igId, token, sender, `${SITE}/img/dm/hello-${val}.jpg`);
    const next = quizStep(answers);
    await sendQuiz(igId, token, { id: sender }, next.text, next);
    return;
  }
  const [sp, st, cn] = answers;
  const r = RECS[`${rule.rec_brand?.trim() || "all"}|${sp}|${st}|${cn}`] ?? RECS[`all|${sp}|${st}|${cn}`];
  if (!r) { console.error("no rec", answers.join("|")); return; }
  const [name, why, url, link, img] = r;
  // 결과는 카드(사료 사진·이름·버튼)로 보내고, 카드가 거절되면 예전처럼 글과 링크로 보내요
  try {
    await graph(`${igId}/messages`, token, { recipient: { id: sender }, message: { attachment: { type: "template", payload: {
      template_type: "generic", elements: [{
        title: cut(`우리 ${spWord(sp)} 추천 · ${name}`, 80), subtitle: cut(why, 80), image_url: img,
        default_action: { type: "web_url", url },
        buttons: [{ type: "web_url", url, title: "스토어에서 보기" }, { type: "web_url", url: link, title: "추천 3가지 비교" }],
      }] } } } });
  } catch (e) {
    console.error("card rejected, sending text", String(e).slice(0, 300));
    const text = `우리 ${spWord(sp)}에게 맞는 사료는\n${name}\n\n${why}\n\n👉 FILIN 스토어에서 보기\n${url}\n\n비슷한 추천 3가지와 하루 급여량은 여기서 볼 수 있어요\n${link}`;
    await graph(`${igId}/messages`, token, { recipient: { id: sender }, message: { text } });
  }
  await db.from("ig_dm_log").update({ answers: answers.join("|"), status: "done", done_at: new Date().toISOString() }).eq("id", row.id);
}

const SITE = "https://dobil-9125.github.io/Filin-app"; // 그림은 GitHub Pages 에 올라간 img/dm/ (tools/make_dm_images.py)
const cut = (s: string, n: number) => Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join("") + "…" : s;
async function sendImage(igId: string, token: string, to: string, url: string) {
  try { await graph(`${igId}/messages`, token, { recipient: { id: to }, message: { attachment: { type: "image", payload: { url } } } }); }
  catch (e) { console.error("image rejected", url, String(e).slice(0, 300)); }
}

// RECS:BEGIN (tools/dm_recs.js 가 만들어요. 손으로 고치지 마세요) [상품, 이유, 스토어 주소, 맞춤추천 결과 주소]
const RECS: Record<string, [string, string, string, string, string]> = {"all|dog|puppy|picky":["토우 훈제연어 & 고구마 퍼피","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971224286","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-puppy.jpg"],
  "all|dog|puppy|tear":["퓨어비타 연어 & 완두","눈물 고민엔 퓨어비타 · 동물성 단백질 하나 + 그레인프리라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13968937897","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-dog-salmon-peas.jpg"],
  "all|dog|puppy|stool":["퓨어비타 연어 & 완두","퍼피 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13968937897","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-dog-salmon-peas.jpg"],
  "all|dog|puppy|allergy":["퓨어비타 연어 & 완두","알러지 고민엔 퓨어비타 · 동물성 단백질이 하나라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13968937897","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-dog-salmon-peas.jpg"],
  "all|dog|puppy|daily":["초이스 퍼피","특별한 고민이 없다면 초이스 · 매일 먹기 좋은 기본 데일리 영양","https://smartstore.naver.com/filin/products/13973620586","https://dobil-9125.github.io/Filin-app/recommend.html#sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-choice-puppy.jpg"],
  "all|dog|adult|picky":["토우 훈제연어 & 고구마","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13934559868","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-dog.jpg"],
  "all|dog|adult|tear":["퓨어비타 연어 & 완두","눈물 고민엔 퓨어비타 · 동물성 단백질 하나 + 그레인프리라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13968937897","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-dog-salmon-peas.jpg"],
  "all|dog|adult|stool":["뉴트리소스 그레인프리 치킨 & 완두","변 고민엔 뉴트리소스 · 소화와 영양소 흡수를 고려한 Good 4 Life 설계","https://smartstore.naver.com/filin/products/13973352006","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-gf-chicken-peas.jpg"],
  "all|dog|adult|allergy":["벨포아 란트굿 슈마우스 미니","알러지 고민엔 벨포아 · 닭·소 대신 곤충 단백질","https://smartstore.naver.com/filin/products/13969086833","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-bellfor-landgut-mini.jpg"],
  "all|dog|adult|daily":["초이스 치킨 & 보리","특별한 고민이 없다면 초이스 · 매일 먹기 좋은 기본 데일리 영양","https://smartstore.naver.com/filin/products/13968717499","https://dobil-9125.github.io/Filin-app/recommend.html#sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-choice-chicken-barley.jpg"],
  "all|dog|senior|picky":["토우 PREY 송어","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "all|dog|senior|tear":["퓨어비타 연어 & 완두","눈물 고민엔 퓨어비타 · 동물성 단백질 하나 + 그레인프리라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13968937897","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-dog-salmon-peas.jpg"],
  "all|dog|senior|stool":["뉴트리소스 그레인프리 시니어 칠면조","변 고민엔 뉴트리소스 · 소화와 영양소 흡수를 고려한 Good 4 Life 설계","https://smartstore.naver.com/filin/products/13973371325","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-gf-senior.jpg"],
  "all|dog|senior|allergy":["벨포아 란트굿 슈마우스 미니","알러지 고민엔 벨포아 · 닭·소 대신 곤충 단백질","https://smartstore.naver.com/filin/products/13969086833","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-bellfor-landgut-mini.jpg"],
  "all|dog|senior|daily":["뉴트리소스 그레인프리 시니어 칠면조","특별한 고민이 없는 7살 이상이라면 뉴트리소스 시니어 · 노견을 위한 데일리 레시피","https://smartstore.naver.com/filin/products/13973371325","https://dobil-9125.github.io/Filin-app/recommend.html#sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-gf-senior.jpg"],
  "all|cat|kitten|picky":["토우 송어 & 훈제연어 (고양이)","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "all|cat|kitten|tear":["퓨어비타 캣 치킨 & 완두","눈물 고민엔 퓨어비타 · 동물성 단백질 하나 + 그레인프리라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|kitten|stool":["뉴트리소스 캣 & 키튼 컨트리 셀렉트","변 고민엔 뉴트리소스 · 소화와 영양소 흡수를 고려한 Good 4 Life 설계","https://smartstore.naver.com/filin/products/13973397249","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-cat-kitten-country.jpg"],
  "all|cat|kitten|allergy":["퓨어비타 캣 치킨 & 완두","알러지 고민엔 퓨어비타 · 동물성 단백질이 하나라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|kitten|daily":["토우 송어 & 훈제연어 (고양이)","키튼 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "all|cat|adult|picky":["토우 송어 & 훈제연어 (고양이)","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "all|cat|adult|tear":["퓨어비타 캣 치킨 & 완두","눈물 고민엔 퓨어비타 · 동물성 단백질 하나 + 그레인프리라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|adult|stool":["뉴트리소스 캣 & 키튼 컨트리 셀렉트","변 고민엔 뉴트리소스 · 소화와 영양소 흡수를 고려한 Good 4 Life 설계","https://smartstore.naver.com/filin/products/13973397249","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-ns-cat-kitten-country.jpg"],
  "all|cat|adult|allergy":["퓨어비타 캣 치킨 & 완두","알러지 고민엔 퓨어비타 · 동물성 단백질이 하나라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|adult|daily":["토우 송어 & 훈제연어 (고양이)","성묘 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "all|cat|senior|picky":["토우 송어 & 훈제연어 (고양이)","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "all|cat|senior|tear":["퓨어비타 캣 치킨 & 완두","눈물 고민엔 퓨어비타 · 동물성 단백질 하나 + 그레인프리라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|senior|stool":["퓨어비타 캣 치킨 & 완두","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|senior|allergy":["퓨어비타 캣 치킨 & 완두","알러지 고민엔 퓨어비타 · 동물성 단백질이 하나라 원재료표가 짧아요","https://smartstore.naver.com/filin/products/13971866418","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-pv-cat-chicken-peas.jpg"],
  "all|cat|senior|daily":["토우 송어 & 훈제연어 (고양이)","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|dog|puppy|picky":["토우 훈제연어 & 고구마 퍼피","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971224286","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-puppy.jpg"],
  "tow|dog|puppy|tear":["토우 훈제연어 & 고구마 퍼피","퍼피 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971224286","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-puppy.jpg"],
  "tow|dog|puppy|stool":["토우 훈제연어 & 고구마 퍼피","퍼피 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971224286","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-puppy.jpg"],
  "tow|dog|puppy|allergy":["토우 훈제연어 & 고구마 퍼피","퍼피 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971224286","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-puppy.jpg"],
  "tow|dog|puppy|daily":["토우 훈제연어 & 고구마 퍼피","퍼피 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971224286","https://dobil-9125.github.io/Filin-app/recommend.html#sp=dog&st=puppy","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-puppy.jpg"],
  "tow|dog|adult|picky":["토우 훈제연어 & 고구마","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13934559868","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-dog.jpg"],
  "tow|dog|adult|tear":["토우 훈제연어 & 고구마","성견 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13934559868","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-dog.jpg"],
  "tow|dog|adult|stool":["토우 훈제연어 & 고구마","성견 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13934559868","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-dog.jpg"],
  "tow|dog|adult|allergy":["토우 PREY 송어","성견 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "tow|dog|adult|daily":["토우 훈제연어 & 고구마","성견 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13934559868","https://dobil-9125.github.io/Filin-app/recommend.html#sp=dog&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-pacific-stream-dog.jpg"],
  "tow|dog|senior|picky":["토우 PREY 송어","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "tow|dog|senior|tear":["토우 PREY 송어","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "tow|dog|senior|stool":["토우 PREY 송어","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "tow|dog|senior|allergy":["토우 PREY 송어","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "tow|dog|senior|daily":["토우 PREY 송어","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971760447","https://dobil-9125.github.io/Filin-app/recommend.html#sp=dog&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-prey-trout-dog.jpg"],
  "tow|cat|kitten|picky":["토우 송어 & 훈제연어 (고양이)","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|kitten|tear":["토우 송어 & 훈제연어 (고양이)","키튼 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|kitten|stool":["토우 송어 & 훈제연어 (고양이)","키튼 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|kitten|allergy":["토우 송어 & 훈제연어 (고양이)","키튼 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|kitten|daily":["토우 송어 & 훈제연어 (고양이)","키튼 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#sp=cat&st=kitten","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|adult|picky":["토우 송어 & 훈제연어 (고양이)","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|adult|tear":["토우 송어 & 훈제연어 (고양이)","성묘 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|adult|stool":["토우 송어 & 훈제연어 (고양이)","성묘 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|adult|allergy":["토우 송어 & 훈제연어 (고양이)","성묘 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|adult|daily":["토우 송어 & 훈제연어 (고양이)","성묘 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#sp=cat&st=adult","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|senior|picky":["토우 송어 & 훈제연어 (고양이)","기호성 고민엔 토우 · 야생 단백질과 훈제 향으로 입 짧은 아이들이 많이 찾는 브랜드","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=picky&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|senior|tear":["토우 송어 & 훈제연어 (고양이)","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=tear&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|senior|stool":["토우 송어 & 훈제연어 (고양이)","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=stool&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|senior|allergy":["토우 송어 & 훈제연어 (고양이)","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#cn=allergy&sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"],
  "tow|cat|senior|daily":["토우 송어 & 훈제연어 (고양이)","시니어 단계에 맞는 레시피","https://smartstore.naver.com/filin/products/13971405756","https://dobil-9125.github.io/Filin-app/recommend.html#sp=cat&st=senior","https://dobil-9125.github.io/Filin-app/img/dm/rec-tow-canyon-river-cat.jpg"]};
// RECS:END

// 댓글 속 서로 다른 @태그 수 (우리 계정·자기 자신은 빼요)
const tagCount = (text: string, ours: string | null, self: string | null) =>
  new Set((text.match(/@[\w.]+/g) ?? []).map((x) => x.slice(1).toLowerCase().replace(/\.+$/, ""))
    .filter((x) => x && x !== ours?.toLowerCase() && x !== self?.toLowerCase())).size;

// ---------- 계정과 토큰 ----------
type Account = { id: number; access_token: string; ig_user_id: string | null; username: string | null; refreshed_at: string };

class GraphError extends Error {
  constructor(msg: string, public status: number, public code: number | null) { super(msg); }
}

async function graph(path: string, token: string, body?: unknown) {
  const r = await fetch(`${hostFor(token)}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new GraphError(`graph ${r.status}: ${JSON.stringify(j).slice(0, 300)}`, r.status, j?.error?.code ?? null);
  return j;
}

// 잠깐 기다리면 풀리는 실패인지 (메타 속도 제한, 일시 오류, 네트워크 문제)
// 메타 오류 번호: 1·2 일시 오류, 4·17·32·613 속도 제한, 80002·80006 인스타 속도 제한
const RETRY_CODES = new Set([1, 2, 4, 17, 32, 613, 80002, 80006]);
function isRetryable(e: unknown) {
  if (!(e instanceof GraphError)) return true; // 네트워크가 끊긴 경우 등
  return e.status === 429 || e.status >= 500 || (e.code !== null && RETRY_CODES.has(e.code));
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
  // 추첨 응모처럼 친구 태그가 조건이면, 모자란 댓글은 기록하지 않고 넘어가요 (태그를 더해 다시 달면 받아요)
  if ((rule.min_tags ?? 0) > 0 && tagCount(text, acc.username, v?.from?.username ?? null) < (rule.min_tags ?? 0)) return;

  // 같은 사람이 같은 규칙으로 이미 받았으면(댓글을 여러 번 달아도) 다시 보내지 않아요
  const { data: before } = await db.from("ig_dm_log").select("id").eq("user_id", userId).eq("rule_id", rule.id)
    .neq("status", "failed").limit(1);
  if (before?.length) return;

  // 같은 댓글에는 한 번만 (메타가 같은 알림을 두 번 보내도 안전하게)
  const { error: dup } = await db.from("ig_dm_log").insert({
    comment_id: commentId, media_id: mediaId, ig_account_id: igId, user_id: userId, username: v?.from?.username ?? null,
    comment_text: text.slice(0, 500), rule_id: rule.id, status: statusAfterFirst(rule),
  });
  if (dup) return; // 이미 처리한 댓글

  try {
    const token = acc.access_token;
    // 댓글 단 사람에게 비공개 답장(DM). 인스타 규칙: 댓글 하나에 한 번, 댓글 뒤 7일 안
    await firstDm(igId, token, commentId, rule);
    if (rule.public_reply.trim()) {
      await graph(`${commentId}/replies`, token, { message: rule.public_reply }).catch((e) => console.error("public reply", String(e)));
    }
  } catch (e) {
    // 속도 제한·일시 오류면 10분 뒤 다시 보내 보고, 그 밖의 실패는 그대로 실패로 남겨요
    const retry = isRetryable(e);
    await db.from("ig_dm_log").update({
      status: retry ? "retry" : "failed", error: String(e).slice(0, 500), attempts: 1,
      next_retry_at: retry ? new Date(Date.now() + RETRY_MINUTES * 60000).toISOString() : null,
    }).eq("comment_id", commentId);
    console.error("private reply failed", retry ? "(will retry)" : "", String(e));
  }
}

// ---------- 실패한 첫 DM 다시 보내기 ----------
// 웹훅이 올 때마다, 그리고 10분마다(선택: supabase/ig-dm-retry-cron.sql) 불려요.
async function retryDue() {
  const now = new Date();
  const { data: rows } = await db.from("ig_dm_log").select("id, comment_id, ig_account_id, rule_id, attempts, created_at, next_retry_at")
    .in("status", ["retry", "retrying"]).lte("next_retry_at", now.toISOString()).order("next_retry_at").limit(30);
  let sent = 0;
  for (const row of rows ?? []) {
    // 다른 실행과 겹치지 않게 먼저 "보내는 중"으로 잡아 둬요 (30분 안에 안 끝나면 다시 잡을 수 있어요)
    const { data: claimed } = await db.from("ig_dm_log")
      .update({ status: "retrying", next_retry_at: new Date(now.getTime() + 30 * 60000).toISOString() })
      .eq("id", row.id).eq("next_retry_at", row.next_retry_at).select("id");
    if (!claimed?.length) continue;
    const fail = (error: string) => db.from("ig_dm_log").update({ status: "failed", error: error.slice(0, 500), next_retry_at: null }).eq("id", row.id);
    // 인스타 규칙: 댓글 뒤 7일이 지나면 그 댓글로는 DM을 못 보내요
    if (now.getTime() - new Date(row.created_at).getTime() > 7 * 86400000 - 60000) { await fail("7일이 지나 다시 보내기를 멈췄어요"); continue; }
    const acc = await getAccount(row.ig_account_id);
    const { data: rule } = await db.from("ig_dm_rules").select("*").eq("id", row.rule_id).maybeSingle();
    if (!acc || !rule) { await fail("계정이나 규칙을 찾지 못했어요"); continue; }
    try {
      await firstDm(row.ig_account_id, acc.access_token, row.comment_id, rule);
      await db.from("ig_dm_log").update({ status: statusAfterFirst(rule), error: null, next_retry_at: null, attempts: row.attempts + 1 }).eq("id", row.id);
      sent++;
    } catch (e) {
      const attempts = row.attempts + 1;
      if (isRetryable(e) && attempts < MAX_ATTEMPTS) {
        await db.from("ig_dm_log").update({ status: "retry", error: String(e).slice(0, 500), attempts,
          next_retry_at: new Date(Date.now() + RETRY_MINUTES * attempts * 60000).toISOString() }).eq("id", row.id);
      } else {
        await db.from("ig_dm_log").update({ status: "failed", error: String(e).slice(0, 500), attempts, next_retry_at: null }).eq("id", row.id);
      }
      console.error("retry failed", row.comment_id, String(e));
    }
  }
  return { checked: rows?.length ?? 0, sent };
}

// ---------- DM 답장이 왔을 때 (팔로우 확인 후 링크 보내기) ----------
// deno-lint-ignore no-explicit-any
async function onMessage(igId: string, m: any) {
  const sender = String(m?.sender?.id ?? "");
  if (!sender || sender === igId || m?.message?.is_echo || !m?.message) return;

  // 스토리 멘션은 DM 으로 와요. 모아 두고 끝내요 (자동 답장 대상 아님)
  // deno-lint-ignore no-explicit-any
  const story = (m.message.attachments ?? []).find((a: any) => a?.type === "story_mention");
  if (story) { await onStoryMention(igId, m, story); return; }

  const since = new Date(Date.now() - FOLLOW_WINDOW_DAYS * 86400000).toISOString();
  const acc = await getAccount(igId);
  if (!acc) return;
  const token = acc.access_token;

  // 답장한 사람의 정보 (답장을 받은 뒤라 볼 수 있어요)
  // deno-lint-ignore no-explicit-any
  // 메타가 잠깐 오류를 내면 한 번 더 물어봐요
  let profile: any = null;
  for (let i = 0; i < 2 && !profile; i++) {
    try { profile = await graph(`${sender}?fields=username,is_user_follow_business`, token); }
    catch (e) { console.error("profile", String(e)); if (i === 0) await sleep(1500); }
  }
  const checked = typeof profile?.is_user_follow_business === "boolean";
  profile ??= {};

  // 이 사람이 팔로우 확인을 기다리는 댓글 기록 찾기 (번호로, 안 맞으면 아이디로)
  let { data: rows } = await db.from("ig_dm_log").select("id, rule_id, status, answers").eq("user_id", sender)
    .eq("ig_account_id", igId).in("status", ["waiting_follow", "quiz"]).gte("created_at", since).order("created_at", { ascending: false }).limit(1);
  if (!rows?.length && profile.username) {
    ({ data: rows } = await db.from("ig_dm_log").select("id, rule_id, status, answers").eq("username", profile.username)
      .eq("ig_account_id", igId).in("status", ["waiting_follow", "quiz"]).gte("created_at", since).order("created_at", { ascending: false }).limit(1));
  }
  const row = rows?.[0];
  if (!row?.rule_id) return; // 기다리는 게 없으면 일반 DM이니 그냥 둬요 (사람이 직접 답해요)

  const { data: rule } = await db.from("ig_dm_rules").select("*").eq("id", row.rule_id).maybeSingle();
  if (!rule) return;
  if (row.status === "quiz") { await onQuiz(igId, token, sender, row, rule, m); return; }

  // 팔로우 여부를 끝내 확인하지 못하면 "팔로우 안 됨" 대신 잠시 뒤 다시 눌러 달라고 해요
  if (!checked) {
    console.error("follow check failed", sender, JSON.stringify(profile).slice(0, 200));
    await sendDm(igId, token, { id: sender }, "팔로우 확인이 잠시 늦어지고 있어요 🙏\n1분 뒤에 아래 버튼을 다시 눌러 주세요!", rule);
    return;
  }
  const follows = profile.is_user_follow_business === true;
  const text = follows ? rule.link_message : rule.not_following_message;
  if (!text?.trim()) return;
  // 팔로우 안 했으면 다시 누를 수 있게 버튼을 또 달아 줘요
  if (follows) await graph(`${igId}/messages`, token, { recipient: { id: sender }, message: { text } });
  else await sendDm(igId, token, { id: sender }, text, rule);
  if (follows) await db.from("ig_dm_log").update({ status: "done", done_at: new Date().toISOString() }).eq("id", row.id);
}

// ---------- 놓친 댓글 챙기기 ----------
// 메타 알림이 안 온 댓글(메타 장애, 계정 일시 정지 등)도 챙기려고, 최근 게시물 댓글을 직접 읽어 와요.
// 키워드가 맞는데 기록이 없는 댓글(7일 안)만 평소처럼 처리해요. 이미 보낸 댓글·사람은 기록으로 걸러져요.
const SWEEP_MEDIA = 10;  // 계정마다 최근 게시물 몇 개를 볼지
async function sweep() {
  const { data: accs } = await db.from("ig_dm_accounts").select("ig_user_id").eq("active", true).not("ig_user_id", "is", null);
  const { data: rules } = await db.from("ig_dm_rules").select("*").eq("active", true);
  if (!rules?.length) return { comments: 0, tried: 0 };
  const since = Date.now() - 7 * 86400000 + 3600000; // 7일 한도에 1시간 여유
  let comments = 0, tried = 0;
  for (const { ig_user_id: igId } of accs ?? []) {
    try {
      const acc = await getAccount(igId);
      if (!acc) continue;
      const mine = (rules as Rule[]).filter((r) => !r.account?.trim() || norm(r.account).replace(/^@/, "") === norm(acc.username ?? ""));
      if (!mine.length) continue;
      // 규칙에 게시물이 정해져 있으면 그 게시물, 아니면 최근 게시물
      let mediaIds = [...new Set(mine.map((r) => r.media_id).filter((x): x is string => !!x))];
      if (mine.some((r) => !r.media_id)) {
        const j = await graph(`${igId}/media?fields=id&limit=${SWEEP_MEDIA}`, acc.access_token);
        mediaIds = [...new Set([...mediaIds, ...(j?.data ?? []).map((m: { id: string }) => m.id)])];
      }
      for (const mediaId of mediaIds) {
        const j = await graph(`${mediaId}/comments?fields=id,text,timestamp,username,from&limit=50`, acc.access_token);
        // deno-lint-ignore no-explicit-any
        const fresh = (j?.data ?? []).filter((c: any) => c?.id && c?.text && new Date(c.timestamp).getTime() > since);
        comments += fresh.length;
        if (!fresh.length) continue;
        // deno-lint-ignore no-explicit-any
        const { data: seen } = await db.from("ig_dm_log").select("comment_id").in("comment_id", fresh.map((c: any) => String(c.id)));
        const done = new Set((seen ?? []).map((r: { comment_id: string }) => r.comment_id));
        for (const c of fresh) {
          if (done.has(String(c.id)) || !c.from?.id) continue;
          await onComment(igId, { id: c.id, text: c.text, from: { id: c.from.id, username: c.from.username ?? c.username }, media: { id: mediaId } });
          tried++;
        }
      }
    } catch (e) { console.error("sweep", igId, String(e).slice(0, 300)); }
  }
  if (tried) console.log("sweep checked new comments", tried);
  return { comments, tried };
}

// ---------- 우리 계정 언급 모으기 (ig-watch 화면에 나와요, 표는 supabase/ig-watch.sql) ----------
// 고객이 글 본문·댓글에 @우리계정 을 쓰면 메타가 mentions 알림을, 스토리에서 언급하면 DM(story_mention)을 보내요.
// 고객 사진·영상은 인스타 주소가 만료되기 전에(스토리는 24시간) 우리 저장소 ig-mentions 에 복사해요.
const cleanText = (s: unknown, max = 500) => Array.from(String(s ?? "")).slice(0, max).join("")
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g, "");

// 저장한 경로를 돌려줘요(실패하면 null). 영상인지는 받은 파일 종류로 알아요(onType)
async function storeCopy(url: string | undefined, path: string, onType?: (t: string) => void): Promise<string | null> {
  if (!url) return null;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    onType?.(r.headers.get("content-type") ?? "");
    const { error } = await db.storage.from("ig-mentions").upload(path, await r.arrayBuffer(), {
      contentType: r.headers.get("content-type") ?? "application/octet-stream", upsert: true,
    });
    return error ? null : path;
  } catch { return null; }
}

// deno-lint-ignore no-explicit-any
async function onMention(igId: string, v: any) {
  const mediaId = String(v?.media_id ?? "");
  if (!mediaId) return;
  const acc = await getAccount(igId);
  if (!acc) return;
  const token = acc.access_token;
  const now = new Date().toISOString();
  if (v?.comment_id) {
    const cid = String(v.comment_id);
    const j = await graph(`${igId}?fields=mentioned_comment.comment_id(${cid}){id,text,timestamp,like_count}`, token);
    const c = j?.mentioned_comment ?? {};
    // 댓글이 달린 게시물 주소 (안 되면 비워 둬요)
    const permalink = await graph(`${mediaId}?fields=permalink`, token).then((x) => x?.permalink ?? null).catch(() => null);
    await db.from("ig_watch_media").upsert({
      source: "mention_comment", media_id: cid, source_key: acc.username, posted_at: c.timestamp ?? null, kind: "댓글", permalink,
      caption: cleanText(c.text), like_count: c.like_count ?? null, updated_at: now,
    });
    return;
  }
  const j = await graph(`${igId}?fields=mentioned_media.media_id(${mediaId}){id,caption,media_type,media_url,timestamp,like_count,comments_count,username}`, token);
  const m = j?.mentioned_media ?? {};
  // 글 주소는 이 API로 안 와서, 원본 게시물 번호로 한 번 더 물어봐요(안 되면 비워 둬요)
  const permalink = await graph(`${mediaId}?fields=permalink`, token).then((x) => x?.permalink ?? null).catch(() => null);
  await db.from("ig_watch_media").upsert({
    source: "mention", media_id: mediaId, source_key: acc.username, username: m.username ?? null, posted_at: m.timestamp ?? null,
    kind: "피드", media_type: m.media_type ?? null, caption: cleanText(m.caption), permalink, media_url: m.media_url ?? null,
    stored_path: await storeCopy(m.media_url, `mention/${acc.username}/${mediaId}`),
    like_count: m.like_count ?? null, comments_count: m.comments_count ?? null, updated_at: now,
  });
}

// deno-lint-ignore no-explicit-any
async function onStoryMention(igId: string, m: any, att: any) {
  const acc = await getAccount(igId);
  if (!acc) return;
  const sender = String(m?.sender?.id ?? "");
  const mid = String(m?.message?.mid ?? `${sender}_${m?.timestamp ?? Date.now()}`);
  const profile = await graph(`${sender}?fields=username`, acc.access_token).catch(() => ({}));
  const url = att?.payload?.url;
  let type = "";
  const stored_path = await storeCopy(url, `story/${acc.username}/${mid.replace(/[^\w-]/g, "").slice(-60)}`, (t) => { type = t; });
  const { error } = await db.from("ig_watch_media").upsert({
    source: "story_mention", media_id: mid, source_key: acc.username, username: profile?.username ?? null,
    posted_at: m?.timestamp ? new Date(Number(m.timestamp)).toISOString() : new Date().toISOString(), kind: "스토리",
    media_type: type.startsWith("video") ? "VIDEO" : type ? "IMAGE" : null, media_url: url ?? null, stored_path, updated_at: new Date().toISOString(),
  });
  if (error) console.error("story mention save", error.message);
}

// deno-lint-ignore no-explicit-any
async function handle(payload: any) {
  for (const entry of payload?.entry ?? []) {
    const igId = String(entry?.id ?? "");
    for (const c of entry?.changes ?? []) {
      if (c?.field === "comments") await onComment(igId, c.value).catch((e) => console.error("comment", String(e)));
      if (c?.field === "mentions") await onMention(igId, c.value).catch((e) => console.error("mention", String(e)));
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

  // 10분마다 부르는 다시 보내기 + 놓친 댓글 챙기기 (supabase/ig-dm-retry-cron.sql). 열쇠는 IG_VERIFY_TOKEN 과 같아요
  if (url.searchParams.get("job") === "retry") {
    if (!VERIFY_TOKEN || req.headers.get("x-retry-key") !== VERIFY_TOKEN) return new Response("forbidden", { status: 403 });
    const retried = await retryDue();
    return Response.json({ ...retried, swept: await sweep() });
  }

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) {
    return new Response("bad signature", { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  // 메타에는 바로 "받았어요"라고 답하고, DM 보내기는 뒤에서 해요
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  // 알림이 온 김에 다시 보낼 차례가 된 실패 DM도 함께 처리해요
  const work = handle(payload).then(() => retryDue()).catch((e) => console.error("retry", String(e)));
  if (rt?.waitUntil) rt.waitUntil(work);
  else await work;
  return new Response("ok", { status: 200 });
});
