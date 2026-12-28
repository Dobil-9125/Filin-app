"""인스타 DM 사료 추천(ig-dm)에 쓰는 그림을 img/dm/ 에 만들어요.
  python3 tools/make_dm_images.py
- hello-dog.jpg / hello-cat.jpg : 강아지·고양이를 고른 뒤 보내는 올리·세리 그림 (1000×1000)
- rec-<상품id>.jpg : 결과 카드 그림 (추천 사료 사진 + 올리 또는 세리)
결과 카드는 1200×628(1.91:1)로 만들어요. 인스타 DM 카드의 기본 그림 비율이에요.
js/catalog.js 에 상품을 더하면 다시 실행하고, img/<상품id>.jpg 사진도 있어야 해요.
"""
import os
import re
from PIL import Image, ImageChops, ImageDraw

ROOT = os.path.join(os.path.dirname(__file__), "..")
IMG = os.path.join(ROOT, "img")
OUT = os.path.join(IMG, "dm")
W, H = 1200, 628
NAVY, PINK_SOFT = (25, 47, 83), (253, 234, 240)  # 필린 공식 색 #192F53 · #F59DBA


def load(name, h):
    # 캐릭터 원본은 img/dm/src/ 에 둬요 (img/ 바로 아래 그림은 앱 한 파일 버전에 모두 들어가서)
    im = Image.open(os.path.join(OUT, "src", name)).convert("RGBA")
    return im.resize((round(im.width * h / im.height), h), Image.LANCZOS)


def base():
    im = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(im)
    d.rectangle([0, H - 14, W, H], fill=NAVY)  # 아래 네이비 띠
    return im, d


def hello(sp):
    # 정사각형 1000×1000 (사진 한 장으로 보내서 비율이 자유로워요)
    im = Image.new("RGB", (1000, 1000), "white")
    d = ImageDraw.Draw(im)
    d.ellipse([110, 130, 890, 910], fill=PINK_SOFT)
    d.rectangle([0, 986, 1000, 1000], fill=NAVY)
    ch = load("oli-jump.png" if sp == "dog" else "seri-jump.png", 760)
    im.paste(ch, ((1000 - ch.width) // 2, 170), ch)
    return im


def rec(pid, sp):
    im, d = base()
    d.ellipse([690, 74, 1170, 554], fill=PINK_SOFT)  # 캐릭터 뒤 분홍 원
    photo = Image.open(os.path.join(IMG, f"{pid}.jpg")).convert("RGB")
    # 사진마다 여백이 달라서, 흰 여백을 잘라 내고 같은 크기 칸(460×480)에 맞춰요
    box = ImageChops.difference(photo, Image.new("RGB", photo.size, "white")).convert("L").point(lambda v: 255 if v > 18 else 0).getbbox()
    photo = photo.crop(box) if box else photo
    scale = min(460 / photo.width, 480 / photo.height)
    photo = photo.resize((round(photo.width * scale), round(photo.height * scale)), Image.LANCZOS)
    im.paste(photo, (400 - photo.width // 2, 70 + (480 - photo.height) // 2))  # 상품 사진은 흰 바탕 그대로
    ch = load("oli-bowl.png" if sp == "dog" else "seri-bowl.png", 500)
    im.paste(ch, (930 - ch.width // 2, H - 14 - ch.height), ch)
    return im


def main():
    os.makedirs(OUT, exist_ok=True)
    for sp in ("dog", "cat"):
        hello(sp).save(os.path.join(OUT, f"hello-{sp}.jpg"), quality=88)
    src = open(os.path.join(ROOT, "js/catalog.js"), encoding="utf8").read()
    items = re.findall(r'^ \{id:"([^"]+)".*?sp:"(dog|cat)"', src, re.M)
    assert items, "catalog.js 에서 상품을 못 찾았어요"
    for pid, sp in items:
        rec(pid, sp).save(os.path.join(OUT, f"rec-{pid}.jpg"), quality=88)
    print(f"img/dm/ 에 그림 {len(items) + 2}개를 만들었어요")


if __name__ == "__main__":
    main()
