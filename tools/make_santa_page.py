import html,sys
# 프롬프트 원문: 프로젝트 파일 instagram/AI프롬프트/산타_현관렌즈_프롬프트_v1.txt
prompt=open(sys.argv[2] if len(sys.argv)>2 else 'santa_prompt.txt',encoding='utf-8').read().strip()
P=html.escape(prompt)
page=f'''<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#14204a">
<link rel="icon" href="icons/icon-192.png?v=5">
<title>FILIN 우리 집 산타 프롬프트</title>
<meta name="description" content="우리 아이 사진 한 장과 이 문장이면 현관 렌즈 너머 산타로 변신! ChatGPT·Gemini에 붙여 넣기만 하세요.">
<meta property="og:title" content="띵동, 누구세요? 우리 집 산타 프롬프트">
<meta property="og:description" content="사진 한 장이면 우리 아이가 산타로. 복사해서 ChatGPT·Gemini에 붙여 넣기만 하세요.">
<meta property="og:image" content="event/santa/santa-cats.jpg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Jua&family=Noto+Sans+KR:wght@400;500;700&display=swap">
<style>
/* 인스타 산타 DM 이벤트용 페이지. 프롬프트 글은 instagram/AI프롬프트/산타_현관렌즈_프롬프트_v1.txt 와 같아요 */
:root{{--navy:#14204a;--ink:#1b2847;--muted:#636d86;--bg:#fffaf2;--line:#efe4d2;--orange:#f6a03c;--orange-ink:#e8861d;--red:#d9402f;--good:#2f7a4f;color-scheme:light}}
*,*::before,*::after{{box-sizing:border-box}}
body{{margin:0;background:var(--bg);color:var(--ink);font-family:"Noto Sans KR",system-ui,-apple-system,sans-serif;font-size:16px;line-height:1.6;word-break:keep-all;overflow-wrap:anywhere}}
img{{max-width:100%;display:block}}
.page{{max-width:560px;margin:0 auto;padding:0 16px 48px}}
.top{{display:flex;align-items:center;justify-content:space-between;padding:14px 0}}
.logo{{font-weight:700;font-size:22px;letter-spacing:.08em;color:var(--navy);text-decoration:none}}
.logo i{{color:var(--red);font-style:normal;font-size:12px;vertical-align:top;margin-left:1px}}
.top small{{color:var(--muted);font-size:13px}}
.hero{{position:relative;border-radius:20px;overflow:hidden;background:var(--navy)}}
.hero img{{width:100%;height:min(56vh,520px);object-fit:cover;object-position:50% 58%}}
.hero .cap{{position:absolute;left:0;right:0;bottom:0;padding:70px 20px 18px;background:linear-gradient(transparent,rgba(10,16,40,.85))}}
.hero h1{{margin:0;font-family:"Jua",sans-serif;font-weight:400;color:#fff;font-size:34px;line-height:1.25}}
.hero h1 em{{font-style:normal;color:#ffb44d}}
.hero .ai{{position:absolute;right:12px;top:12px;background:rgba(0,0,0,.45);color:#fff;font-size:12px;padding:3px 10px;border-radius:20px}}
.copy{{display:block;width:100%;margin:18px 0 6px;padding:18px;border:0;border-radius:16px;background:var(--orange);color:var(--navy);font-family:"Jua",sans-serif;font-size:24px;cursor:pointer;box-shadow:0 4px 0 #d9862a}}
.copy:active{{transform:translateY(2px);box-shadow:0 2px 0 #d9862a}}
.copy.done{{background:var(--good);color:#fff;box-shadow:0 4px 0 #22593a}}
.hint{{text-align:center;color:var(--muted);font-size:13px;margin:0 0 6px}}
h2{{font-family:"Jua",sans-serif;font-weight:400;font-size:24px;color:var(--navy);margin:30px 0 12px}}
ol.steps{{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}}
ol.steps li{{display:flex;gap:12px;align-items:flex-start;background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px}}
ol.steps b.n{{flex:none;width:30px;height:30px;border-radius:50%;background:var(--orange);color:var(--navy);display:flex;align-items:center;justify-content:center;font-weight:700}}
.apps{{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}}
.apps a{{display:block;text-align:center;padding:12px 8px;border-radius:12px;background:var(--navy);color:#fff;text-decoration:none;font-weight:700;font-size:15px}}
.apps a span{{display:block;font-weight:400;font-size:12px;opacity:.8}}
.tips{{background:#fff3e0;border-radius:14px;padding:14px 16px;font-size:15px}}
.tips p{{margin:0 0 8px}}.tips p:last-child{{margin:0}}
details{{background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px 14px}}
summary{{cursor:pointer;font-weight:700;color:var(--navy)}}
pre{{white-space:pre-wrap;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.55;margin:12px 0 0;color:#333;user-select:all;-webkit-user-select:all}}
.ex{{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}}
.ex img{{width:100%;height:auto;aspect-ratio:3/4;object-fit:cover;border-radius:10px}}
.end{{margin-top:30px;text-align:center}}
.end p{{margin:0 0 12px}}
.end .tag{{color:var(--orange-ink);font-weight:700}}
.rec{{display:inline-block;margin-top:4px;padding:12px 20px;border-radius:30px;border:2px solid var(--navy);color:var(--navy);text-decoration:none;font-weight:700}}
.foot{{margin-top:28px;text-align:center;color:var(--muted);font-size:12px}}
.foot a{{color:var(--muted)}}
</style>
</head>
<body>
<div class="page">
<header class="top"><a class="logo" href="https://www.instagram.com/filin.official/">FILIN<i>♥</i></a><small>강아지·고양이 모두 가능</small></header>

<div class="hero"><img src="event/santa/santa-cats.jpg" alt="현관문 렌즈 너머로 보이는 산타 모자를 쓴 흰 고양이 두 마리" width="900" height="1200"><span class="ai">AI로 꾸민 이미지</span>
<div class="cap"><h1>띵동, 누구세요?<br><em>우리 집 산타 프롬프트</em></h1></div></div>

<button class="copy" id="copy" type="button">🎅 프롬프트 복사하기</button>
<p class="hint" id="hint">한 번 누르면 긴 영어 문장이 통째로 복사돼요</p>

<h2>이렇게 만들어요</h2>
<ol class="steps">
<li><b class="n">1</b><div>위 <b>복사하기</b> 버튼을 눌러요.</div></li>
<li><b class="n">2</b><div>ChatGPT나 Gemini 앱을 열고, 우리 아이 얼굴이 잘 보이는 사진 1장을 올려요.<div class="apps"><a href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPT 열기<span>따뜻하고 포근한 분위기</span></a><a href="https://gemini.google.com/" target="_blank" rel="noopener">Gemini 열기<span>우리 아이와 똑 닮게</span></a></div></div></li>
<li><b class="n">3</b><div>입력 칸을 길게 눌러 <b>붙여넣기</b> 하고 보내면 끝!</div></li>
</ol>

<h2>잘 나오는 팁</h2>
<div class="tips">
<p>📸 정면에서 얼굴이 잘 보이는 밝은 사진이 제일 잘 나와요. 여러 마리가 함께 찍힌 사진도 괜찮아요.</p>
<p>🎨 털색이 다르게 나오면 "털 색과 무늬를 원본 사진과 똑같이 다시 만들어 줘"라고 한 번 더 보내 보세요.</p>
<p>⏳ ChatGPT 무료는 이미지 만들기 횟수 제한이 있어요. 막히면 Gemini로 해 보세요!</p>
</div>

<h2>이런 사진이 나와요</h2>
<div class="ex"><img src="event/santa/santa-luna.jpg" alt="산타 옷을 입은 보스턴테리어" loading="lazy" width="480" height="640"><img src="event/santa/santa-jini.jpg" alt="산타 옷을 입은 흰 몰티즈" loading="lazy" width="480" height="640"><img src="event/santa/santa-greycat.jpg" alt="산타 옷을 입은 회색 고양이" loading="lazy" width="480" height="640"></div>

<h2>프롬프트 전체 보기</h2>
<details><summary>복사가 안 되면 여기를 눌러 직접 복사하세요</summary>
<pre id="prompt">{P}</pre></details>

<div class="end">
<p>완성된 사진은 <span class="tag">#필린산타</span> 와 함께 올려 주세요.<br>FILIN이 구경 갈게요 🎄</p>
<a class="rec" href="recommend.html">우리 아이 맞춤 사료 찾기 →</a>
</div>
<p class="foot">예시 사진은 보호자 허락을 받아 AI로 꾸민 이미지예요.<br><a href="https://www.instagram.com/filin.official/">@filin.official</a></p>
</div>
<script>
(function(){{
  var btn=document.getElementById('copy'),hint=document.getElementById('hint'),pre=document.getElementById('prompt');
  var text=pre.textContent;
  function ok(){{btn.textContent='✓ 복사됐어요! 이제 붙여 넣기만 하세요';btn.classList.add('done');hint.textContent='ChatGPT나 Gemini에 사진과 함께 붙여 넣어 보내세요';}}
  function fallback(){{
    var ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.top='0';ta.style.opacity='0';
    document.body.appendChild(ta);ta.focus();ta.select();ta.setSelectionRange(0,text.length);
    var done=false;try{{done=document.execCommand('copy');}}catch(e){{}}
    document.body.removeChild(ta);
    if(done)ok();else{{pre.parentNode.open=true;pre.scrollIntoView({{behavior:'smooth',block:'center'}});hint.textContent='자동 복사가 막혀 있어요. 아래 글을 길게 눌러 전체 선택 후 복사해 주세요';}}
  }}
  btn.addEventListener('click',function(){{
    if(navigator.clipboard&&window.isSecureContext){{navigator.clipboard.writeText(text).then(ok,fallback);}}else fallback();
  }});
}})();
</script>
</body>
</html>
'''
open(sys.argv[1],'w',encoding='utf-8').write(page)
