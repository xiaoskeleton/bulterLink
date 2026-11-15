import base64
import io
import json
import sys

from PIL import Image, ImageDraw

frames = json.load(sys.stdin)
columns = 3 if len(frames) > 4 else len(frames)
tiles = []
for frame in frames:
    with Image.open(io.BytesIO(base64.b64decode(frame["jpeg"], validate=True))) as decoded:
        photo = decoded.convert("RGB")
        photo.thumbnail((576, 576), Image.Resampling.LANCZOS)
        tiles.append(photo)
rows = [tiles[i:i + columns] for i in range(0, len(tiles), columns)]
label_height = 22
canvas = Image.new("RGB", (max(sum(p.width for p in row) for row in rows),
                           sum(max(p.height for p in row) + label_height for row in rows)), "#171717")
draw = ImageDraw.Draw(canvas)
index = y = 0
for row in rows:
    x = 0
    for photo in row:
        canvas.paste(photo, (x, y))
        draw.text((x + 6, y + photo.height + 3), f"{index + 1}  {frames[index]['offset_ms'] / 1000:+.2f}s", fill="white")
        x += photo.width
        index += 1
    y += max(p.height for p in row) + label_height

canvas.save(sys.stdout.buffer, format="JPEG", quality=88)
