#!/usr/bin/env python3
"""Opt-in microphone capture worker. Audio is sent to the host for transcription."""

from __future__ import annotations

import argparse
import base64
import io
import json
import queue
import sys
import time
import wave

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except (AttributeError, OSError, ValueError):
    pass

RATE = 16000
BLOCK_MS = 100
BLOCK_SAMPLES = RATE * BLOCK_MS // 1000
PRE_ROLL = 3
SILENCE_BLOCKS = 6
MAX_BLOCKS = 180
RMS_THRESHOLD = 0.012


def emit(event: dict) -> None:
    sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def wav_bytes(pcm: bytes) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(pcm)
    return out.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description="Capture microphone audio for Aurabot speech recognition")
    parser.add_argument("--device", default="", help="sounddevice device name or index")
    args = parser.parse_args()
    try:
        import numpy as np
        import sounddevice as sd
    except ImportError as error:
        emit({"type": "error", "message": f"麦克风缺少 Python 依赖：{error}。请安装 sounddevice 和 numpy。"})
        return 2

    device = args.device.strip() or None
    try:
        stream = sd.InputStream(samplerate=RATE, channels=1, dtype="int16", blocksize=BLOCK_SAMPLES, device=device)
        stream.start()
    except Exception as error:
        emit({"type": "error", "message": f"无法打开麦克风（{device or '系统默认'}）：{error}"})
        return 1

    emit({"type": "ready", "device": str(device or "default")})
    pre_roll: list[bytes] = []
    speech: list[bytes] = []
    silence = 0
    started_at = 0

    def finish() -> None:
        nonlocal speech, silence, started_at
        if len(speech) < 5:
            speech = []
            silence = 0
            started_at = 0
            return
        pcm = b"".join(speech)
        end = int(time.time() * 1000)
        emit({"type": "audio", "audio": base64.b64encode(wav_bytes(pcm)).decode("ascii"),
              "from": started_at, "to": end})
        speech = []
        silence = 0
        started_at = 0

    try:
        while True:
            block, overflowed = stream.read(BLOCK_SAMPLES)
            if overflowed:
                pre_roll.clear()
                if speech:
                    finish()
            raw = np.asarray(block, dtype="<i2").reshape(-1).tobytes()
            rms = float(np.sqrt(np.mean(np.asarray(block, dtype=np.float32) ** 2))) / 32768.0
            if not speech:
                pre_roll.append(raw)
                del pre_roll[:-PRE_ROLL]
                if rms < RMS_THRESHOLD:
                    continue
                speech = list(pre_roll)
                started_at = int(time.time() * 1000) - len(pre_roll) * BLOCK_MS
                pre_roll.clear()
                silence = 0
                continue
            speech.append(raw)
            silence = silence + 1 if rms < RMS_THRESHOLD else 0
            if silence >= SILENCE_BLOCKS or len(speech) >= MAX_BLOCKS:
                finish()
    except KeyboardInterrupt:
        finish()
    except Exception as error:
        emit({"type": "error", "message": f"麦克风采集失败：{error}"})
        return 1
    finally:
        try:
            stream.stop()
            stream.close()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
