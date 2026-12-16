"""카드뉴스를 예약 올리기 표(ig_posts)에 '확인 전'으로 넣어요. 요셉님이 posts.html 에서 승인해야 올라가요.

  IG_POST_KEY=<IG_VERIFY_TOKEN 값> python3 tools/ig_post_add.py \
      --account filin.official --title "월 저장해 두세요 · 겨울 산책" --when "2026-12-21 19:00" \
      --caption 캡션.txt 1.png 2.png 3.png  [--id 12  (확인 전 글을 바꿀 때)]

그림은 PNG 도 되고, 메타 규칙에 맞게 JPEG(품질 92)로 바꿔서 보내요. --when 은 한국 시간.
"""
import argparse, base64, io, json, os, sys, urllib.request
from PIL import Image

URL = "https://eiojasxqcgfhypzvgdzp.supabase.co/functions/v1/ig-post?job=add"


def to_jpeg_b64(path: str) -> str:
    im = Image.open(path)
    if im.mode != "RGB":
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.convert("RGBA").split()[-1])
        im = bg
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=92)
    return base64.b64encode(buf.getvalue()).decode()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--account", required=True)
    ap.add_argument("--title", default="")
    ap.add_argument("--when", required=True, help="한국 시간 'YYYY-MM-DD HH:MM'")
    ap.add_argument("--caption", required=True, help="본문 글 파일(UTF-8)")
    ap.add_argument("--id", type=int)
    ap.add_argument("images", nargs="+")
    a = ap.parse_args()
    key = os.environ.get("IG_POST_KEY") or sys.exit("IG_POST_KEY 가 없어요")
    body = {
        "account": a.account, "title": a.title, "id": a.id,
        "scheduled_at": a.when.replace(" ", "T") + ":00+09:00",
        "caption": open(a.caption, encoding="utf-8").read().strip(),
        "images": [to_jpeg_b64(p) for p in a.images],
    }
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), method="POST",
                                 headers={"x-post-key": key, "Content-Type": "application/json"})
    try:
        print(urllib.request.urlopen(req, timeout=120).read().decode())
    except urllib.error.HTTPError as e:
        sys.exit(f"{e.code} {e.read().decode()}")


if __name__ == "__main__":
    main()
