import base64
import io
import json
import sys

from PIL import Image, ImageDraw

def decode_frame(frame, size):
    with Image.open(io.BytesIO(base64.b64decode(frame["jpeg"], validate=True))) as decoded:
        photo = decoded.convert("RGB")
        photo.thumbnail(size, Image.Resampling.LANCZOS)
        return photo


def jpeg_base64(image):
    encoded = io.BytesIO()
    image.save(encoded, format="JPEG", quality=72, optimize=True)
    return base64.b64encode(encoded.getvalue()).decode("ascii")


def event_check_sheet(frames):
    width, height, label = 320, 180, 18
    canvas = Image.new("RGB", (2 * width, 2 * (height + label)), "#171717")
    draw = ImageDraw.Draw(canvas)
    tiles = [decode_frame(frame, (width, height)) for frame in frames]
    for index in range(4):
        x = index % 2 * width
        y = index // 2 * (height + label)
        tile_index = len(tiles) - 1 if index == 3 else index
        if index < 3 and index >= len(tiles) - 1:
            draw.text((x + 6, y + height), "NO FRAME", fill="white")
            continue
        photo = tiles[tile_index]
        canvas.paste(photo, (x + (width - photo.width) // 2, y + (height - photo.height) // 2))
        offset = frames[tile_index]["offset_ms"] / 1000
        draw.text((x + 6, y + height), f"{index + 1}  {offset:+.2f}s", fill="white")
    return {"jpeg": jpeg_base64(canvas), "tail": jpeg_base64(tiles[-1])}


frames = json.load(sys.stdin)
if "--event-check" in sys.argv:
    json.dump(event_check_sheet(frames), sys.stdout)
    sys.exit(0)

columns = 3 if len(frames) > 4 else len(frames)
tiles = [decode_frame(frame, (576, 576)) for frame in frames]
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
