# Распознавание речи: python3 transcribe.py файл -> JSON [{"w": слово, "s": начало, "e": конец}]
import json, os, sys
from faster_whisper import WhisperModel

model = WhisperModel(os.environ.get("WHISPER_MODEL", "base"), device="cpu", compute_type="int8")
segments, _ = model.transcribe(sys.argv[1], word_timestamps=True, vad_filter=True, beam_size=1, condition_on_previous_text=False)
print(json.dumps([{"w": w.word.strip(), "s": w.start, "e": w.end} for seg in segments for w in seg.words], ensure_ascii=False))
