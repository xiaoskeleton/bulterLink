import base64
import sys

import cv2
import numpy as np


def face_portrait(jpeg):
    image = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None
    gray = cv2.equalizeHist(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY))
    detector = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    faces = detector.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=6, minSize=(40, 40))
    if len(faces) != 1:
        return None
    x, y, width, height = faces[0]
    if x < 2 or y < 2 or x + width > image.shape[1] - 2 or y + height > image.shape[0] - 2:
        return None
    pad = round(max(width, height) * 0.18)
    portrait = image[max(0, y-pad):y+height+pad, max(0, x-pad):x+width+pad]
    ok, encoded = cv2.imencode(".jpg", portrait)
    return base64.b64encode(encoded).decode() if ok else None


if __name__ == "__main__":
    print(face_portrait(sys.stdin.buffer.read()) or "")
