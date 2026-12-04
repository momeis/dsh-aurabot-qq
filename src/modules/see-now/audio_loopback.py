#!/usr/bin/env python3
"""Emit timestamped 16 kHz mono PCM packets from a Windows WASAPI loopback device."""

import argparse
import array
import json
import struct
import sys
import time


def emit(device_name):
    try:
        import pyaudiowpatch as pyaudio
    except ImportError:
        raise RuntimeError("缺 pyaudiowpatch；请在运行 Aurabot 的 Python 中执行 pip install pyaudiowpatch")

    audio = pyaudio.PyAudio()
    stream = None
    try:
        try:
            devices = list(audio.get_loopback_device_info_generator())
        except Exception as error:
            raise RuntimeError("列举 WASAPI 回环设备失败：" + str(error))
        if device_name:
            matches = [item for item in devices if device_name.casefold() in str(item.get("name", "")).casefold()]
            if not matches:
                raise RuntimeError("没有匹配的 WASAPI 回环设备；可运行 python audio_loopback.py --list-devices 查询")
            device = matches[0]
        else:
            try:
                device = audio.get_default_wasapi_loopback()
            except Exception:
                device = devices[0] if devices else None
        if not device:
            raise RuntimeError("系统没有可用的 WASAPI 回环设备；需要 Windows 音频输出设备")

        rate = int(device.get("defaultSampleRate") or 48000)
        channels = min(2, max(1, int(device.get("maxInputChannels") or 1)))
        frames_per_buffer = max(256, int(rate / 50))
        phase = 0

        def callback(data, _frame_count, _time_info, _status):
            nonlocal phase
            if not data:
                return (None, pyaudio.paContinue)
            samples = array.array("h")
            samples.frombytes(data)
            if sys.byteorder != "little":
                samples.byteswap()
            mono = []
            for offset in range(0, len(samples) - channels + 1, channels):
                total = sum(samples[offset:offset + channels]) // channels
                phase += 16000
                while phase >= rate:
                    phase -= rate
                    mono.append(max(-32768, min(32767, total)))
            if mono:
                payload = array.array("h", mono)
                if sys.byteorder != "little":
                    payload.byteswap()
                pcm = payload.tobytes()
                sys.stdout.buffer.write(struct.pack("<QI", int(time.time() * 1000), len(pcm)))
                sys.stdout.buffer.write(pcm)
                sys.stdout.buffer.flush()
            return (None, pyaudio.paContinue)

        stream = audio.open(format=pyaudio.paInt16, channels=channels, rate=rate,
                            input=True, input_device_index=int(device["index"]),
                            frames_per_buffer=frames_per_buffer, stream_callback=callback)
        print(json.dumps({"event": "device", "name": device["name"], "rate": rate, "channels": channels}),
              file=sys.stderr, flush=True)
        while stream.is_active():
            time.sleep(0.25)
    finally:
        if stream is not None:
            stream.stop_stream()
            stream.close()
        audio.terminate()


def list_devices():
    try:
        import pyaudiowpatch as pyaudio
    except ImportError:
        raise RuntimeError("缺 pyaudiowpatch；请在运行 Aurabot 的 Python 中执行 pip install pyaudiowpatch")
    audio = pyaudio.PyAudio()
    try:
        try:
            default = audio.get_default_wasapi_loopback()
        except Exception:
            default = None
        devices = [{"name": row["name"], "index": row["index"], "default": bool(default and row["index"] == default["index"])}
                   for row in audio.get_loopback_device_info_generator()]
        print(json.dumps(devices, ensure_ascii=False))
    finally:
        audio.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", default="")
    parser.add_argument("--list-devices", action="store_true")
    args = parser.parse_args()
    try:
        if args.list_devices:
            list_devices()
        else:
            emit(args.device)
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        raise SystemExit(2)
