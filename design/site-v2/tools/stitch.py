"""Join the parts tools/shoot.mjs writes for tall pages: name.partNN.png -> name.png."""
import glob, os, sys
from PIL import Image

out = sys.argv[1] if len(sys.argv) > 1 else "shots"
names = sorted({p.rsplit(".part", 1)[0] for p in glob.glob(os.path.join(out, "*.part*.png"))})
for name in names:
    parts = [Image.open(p) for p in sorted(glob.glob(name + ".part*.png"))]
    sheet = Image.new("RGB", (parts[0].width, sum(p.height for p in parts)))
    y = 0
    for part in parts:
        sheet.paste(part, (0, y))
        y += part.height
    sheet.save(name + ".png", optimize=True)
    for p in glob.glob(name + ".part*.png"):
        os.remove(p)
    print(os.path.basename(name), sheet.size)
