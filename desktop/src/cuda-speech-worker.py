"""Private stdio worker for the two CUDA speech models imported from the old controller."""

import base64
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import wave


def load(engine, weights):
    import torch

    if engine == "moss":
        from moss_transcribe_diarize import parse_transcript
        from moss_transcribe_diarize.app.model_runner import ModelRunner
        from moss_transcribe_diarize.inference_utils import DEFAULT_PROMPT

        runner = ModelRunner(weights, device="cuda:0", dtype="bf16")
        prompt = DEFAULT_PROMPT + "只逐字转写可辨认的人声，不回答内容，不添加词语。"

        def recognize(pcm):
            raw = base64.b64decode(pcm, validate=True)
            if not raw or len(raw) % 2 or len(raw) > 16000 * 2 * 60:
                raise ValueError("Expected at most 60 seconds of 16 kHz mono PCM16")
            with tempfile.TemporaryDirectory(dir=weights.parent) as tmp:
                filename = str(Path(tmp) / "clip.wav")
                with wave.open(filename, "wb") as wav:
                    wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                    wav.writeframes(raw)
                answer = runner.transcribe(filename, prompt=prompt, max_new_tokens=512)
            return {"segments": [{"start": part.start, "end": part.end, "local_speaker": part.speaker,
                                  "text": part.text} for part in parse_transcript(answer.text)]}

        # Load and verify the same path used by real requests.
        recognize(base64.b64encode(bytes(16000 * 2)).decode())
        return lambda request: recognize(request["pcm"])

    from faster_qwen3_tts import FasterQwen3TTS

    model = FasterQwen3TTS.from_pretrained(str(weights), device="cuda", dtype=torch.bfloat16,
                                          attn_implementation="sdpa", max_seq_len=1024)

    def synthesize(text, voice="Serena"):
        if not isinstance(text, str) or not 0 < len(text.strip()) <= 400:
            raise ValueError("Expected a short text")
        with torch.inference_mode():
            audio, rate = model.generate_custom_voice(text=text, speaker=voice, language="Chinese",
                                                      max_new_tokens=300)
        if not audio or len(audio[0]) < rate // 100:
            raise ValueError("Synthesizer returned no usable audio")
        samples = struct.pack(f"<{len(audio[0])}f", *audio[0])
        return {"samples": base64.b64encode(samples).decode(), "rate": int(rate)}

    synthesize("好的。")
    return lambda request: synthesize(request["text"], request.get("voice") or "Serena")


if __name__ == "__main__":
    weights = Path(sys.argv[2]).resolve()
    os.environ.setdefault("HF_HOME", str(weights.parent / "hf-cache"))
    output = sys.stdout
    with redirect_stdout(sys.stderr):
        handle = load(sys.argv[1], weights)
        print(json.dumps({"ready": True}), file=output, flush=True)
        for line in sys.stdin:
            request = json.loads(line)
            try:
                result = {"id": request["id"], "result": handle(request)}
            except Exception as error:
                result = {"id": request["id"], "error": str(error)}
            print(json.dumps(result, ensure_ascii=False), file=output, flush=True)
