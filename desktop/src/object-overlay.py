import base64
import io
import json
import sys

from collections import defaultdict

from PIL import Image, ImageDraw, ImageStat


def decode(jpeg):
    return Image.open(io.BytesIO(base64.b64decode(jpeg))).convert("RGB")


def bounds(frame, box):
    return tuple(round(v * (frame.width if i % 2 == 0 else frame.height) / 1000) for i, v in enumerate(box))


def agrees(current, old, box):
    if abs(current.width / current.height - old.width / old.height) > 0.01:
        return False
    patches = [frame.crop(bounds(frame, box)).convert("L").resize((12, 12)) for frame in (current, old)]
    if min(ImageStat.Stat(patch).stddev[0] for patch in patches) < 18:
        return False
    error = sum(abs(a - b) for a, b in zip(patches[0].getdata(), patches[1].getdata())) / 144
    return error <= 9


def draw(frame, row):
    x, y, right, bottom = bounds(frame, row["box"])
    painter = ImageDraw.Draw(frame)
    label = row["label"]
    painter.rectangle((x, y, right, bottom), outline="#52f5da", width=max(2, frame.width // 220))
    text_bottom = max(15, y)
    painter.rectangle((x, text_bottom - 15, x + 7 * len(label) + 6, text_bottom), fill="#102a2b")
    painter.text((x + 3, text_bottom - 14), label, fill="#ffffff")


def encode(frame):
    buffer = io.BytesIO()
    frame.save(buffer, format="JPEG", quality=85)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


payload = json.load(sys.stdin)
original = decode(payload["jpeg"])
annotated = original.copy()
current = []
groups = defaultdict(list)
for row in payload["rows"]:
    groups[row.get("frame_id") or row["jpeg"]].append(row)

historical = []
for rows in groups.values():
    old = decode(rows[0]["jpeg"])
    unmatched = []
    for row in rows:
        if row["same_camera"] and agrees(original, old, row["box"]):
            current.append(row["label"])
            draw(annotated, row)
        else:
            unmatched.append(row)
    if not unmatched:
        continue
    regions = [bounds(old, row["box"]) for row in unmatched]
    left = max(0, min(r[0] for r in regions) - old.width // 10)
    top = max(0, min(r[1] for r in regions) - old.height // 10)
    right = min(old.width, max(r[2] for r in regions) + old.width // 10)
    bottom = min(old.height, max(r[3] for r in regions) + old.height // 10)
    for row in unmatched:
        draw(old, row)
    patch = old.crop((left, top, right, bottom))
    patch.thumbnail((400, 260), Image.Resampling.LANCZOS)
    historical.append(patch)

sheet = None
if historical:
    rows = [historical[i:i + 2] for i in range(0, len(historical), 2)]
    sheet = Image.new("RGB", (max(sum(f.width for f in row) for row in rows),
                              sum(max(f.height for f in row) for row in rows)), "#171717")
    y = 0
    for row in rows:
        x = 0
        for frame in row:
            sheet.paste(frame, (x, y))
            x += frame.width
        y += max(f.height for f in row)
json.dump({"confirmed": current, "first": encode(annotated) if current else None,
           "history": encode(sheet) if sheet else None}, sys.stdout)
