import sys, random, glob
from PIL import Image
d, out = sys.argv[1], sys.argv[2]
fs = sorted(glob.glob(d + '/**/*.jpg', recursive=True)); random.seed(1); fs = random.sample(fs, min(12, len(fs)))
W = 320; tiles = []
for f in fs:
    im = Image.open(f).convert('RGB'); im.thumbnail((W, W)); t = Image.new('RGB', (W, W)); t.paste(im, ((W-im.width)//2, (W-im.height)//2)); tiles.append(t)
sheet = Image.new('RGB', (W*4, W*3))
for i, t in enumerate(tiles): sheet.paste(t, ((i % 4)*W, (i//4)*W))
sheet.save(out)
