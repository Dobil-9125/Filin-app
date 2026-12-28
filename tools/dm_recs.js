// 인스타 DM 사료 추천(ig-dm)의 답 표를 js/catalog.js 추천 규칙으로 다시 만들어 index.ts 안에 넣어요.
// catalog.js(상품·가격·스토어 주소·추천 규칙)를 고치면 이걸 실행하고 ig-dm 을 다시 배포하세요.
//   node tools/dm_recs.js
// 대시보드 편집기에 index.ts 한 파일만 붙여 넣어 배포할 수 있게, 표를 index.ts 안 RECS 칸에 바로 써요.
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "js/catalog.js"), "utf8");
const SITE = "https://dobil-9125.github.io/Filin-app";
const PAGE = `${SITE}/recommend.html`;
const STAGES = { dog: ["puppy", "adult", "senior"], cat: ["kitten", "adult", "senior"] };
const CONCERNS = ["picky", "tear", "stool", "allergy", "daily"];

// brand 를 주면 그 브랜드 상품 안에서만 추천해요 (예: 토우 계정은 tow)
function load(brand) {
  const keep = brand ? `P.splice(0, P.length, ...P.filter(p => p.b === ${JSON.stringify(brand)}));` : "";
  return new Function("stageOf", "sizeOf", `${src};${keep}return {recommend, storeUrl, BRANDS, spName, stageName};`)(
    (pt) => pt.stage, (pt) => pt.size);
}

const out = {};
for (const scope of ["all", "tow"]) {
  const C = load(scope === "all" ? null : scope);
  for (const sp of ["dog", "cat"]) for (const st of STAGES[sp]) for (const cn of CONCERNS) {
    const r = C.recommend({ sp, stage: st, size: "small", concerns: cn === "daily" ? [] : [cn], allergies: [], active: "normal" })[0];
    if (!r) continue; // 이 브랜드엔 맞는 게 없으면 서버가 전체 상품 답을 써요
    const link = `${PAGE}#${cn === "daily" ? "" : `cn=${cn}&`}sp=${sp}&st=${st}`;
    out[`${scope}|${sp}|${st}|${cn}`] = [`${C.BRANDS[r.p.b].name} ${r.p.n}`, r.why[0] ?? "", C.storeUrl(r.p), link, `${SITE}/img/dm/rec-${r.p.id}.jpg`];
  }
}

// 한 통 1,000바이트 한도 안에 드는지 미리 확인해요 (서버의 결과 문구 틀과 같은 길이로 셈)
for (const [k, [name, why, url, link, img]] of Object.entries(out)) {
  if (!fs.existsSync(path.join(root, "img/dm", path.basename(img)))) throw new Error(`그림이 없어요: ${img} (python3 tools/make_dm_images.py)`);
  const msg = `우리 고양이에게 맞는 사료는\n${name}\n\n${why}\n\n👉 FILIN 스토어에서 보기\n${url}\n\n비슷한 추천 3가지와 하루 급여량은 여기서 볼 수 있어요\n${link}`;
  if (Buffer.byteLength(msg) > 950) throw new Error(`DM이 너무 길어요: ${k} (${Buffer.byteLength(msg)}바이트)`);
}

const file = path.join(root, "supabase/functions/ig-dm/index.ts");
const ts = fs.readFileSync(file, "utf8");
const block = `// RECS:BEGIN (tools/dm_recs.js 가 만들어요. 손으로 고치지 마세요) [상품, 이유, 스토어 주소, 맞춤추천 결과 주소]\n` +
  `const RECS: Record<string, [string, string, string, string, string]> = ${JSON.stringify(out, null, 0).replace(/\],"/g, '],\n  "')};\n// RECS:END`;
const next = ts.replace(/\/\/ RECS:BEGIN[\s\S]*?\/\/ RECS:END/, block);
if (next === ts && !ts.includes(block)) throw new Error("index.ts 에 RECS:BEGIN … RECS:END 칸이 없어요");
fs.writeFileSync(file, next);
console.log(`추천 답 ${Object.keys(out).length}개를 index.ts 에 넣었어요`);
