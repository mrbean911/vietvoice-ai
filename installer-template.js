/**
 * installer-template.js - Tự sinh bộ cài 1-click "CaiDat-VieNeu-Local.bat"
 * nhúng sẵn Extension ID của chính máy hiện tại (chrome.runtime.id).
 * Khi chạy trên bất kỳ máy Windows nào:
 *   1. Tự cài uv + Python 3.12 (không cần cài Python trước)
 *   2. Tự nhận diện NVIDIA GPU (CUDA) hoặc CPU
 *   3. Tự cài PyTorch + VieNeu SDK + transformers
 *   4. Tự tạo server.py + native_host.py + đăng ký Native Messaging cho Edge & Chrome
 *   5. Tự khởi động server sẵn sàng cho ViệtVoice AI
 */
(function (root) {
  'use strict';

  const SERVER_PY = `"""VieNeu Local TTS Server cho extension ViệtVoice AI."""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import torch


class VieNeuEngine:
    def __init__(self, device: str | None = None, mode: str = "v3turbo", max_batch_size: int = 8):
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        self.mode = mode
        self.max_batch_size = max_batch_size
        self.gpu_name = torch.cuda.get_device_name(0) if self.device.startswith("cuda") and torch.cuda.is_available() else None
        self.tts = None
        self.loading = True
        self.error: str | None = None
        self.voices: list[dict] = []
        self.default_voice: str | None = None
        self._lock = threading.Lock()
        self._voice_cache: dict[str, object] = {}

    @property
    def ready(self) -> bool:
        return self.tts is not None and not self.loading and self.error is None

    def load(self) -> None:
        self.loading = True
        self.error = None
        t0 = time.time()
        print(f"[VieNeu Local] Dang nap model '{self.mode}' tren {self.device}" + (f" ({self.gpu_name})" if self.gpu_name else "") + "...", flush=True)
        try:
            from vieneu import Vieneu

            backend = "pytorch" if self.device.startswith("cuda") else "onnx"
            try:
                self.tts = Vieneu(
                    mode=self.mode,
                    device=self.device,
                    backend=backend,
                    max_batch_size=self.max_batch_size,
                )
            except TypeError:
                self.tts = Vieneu(mode=self.mode, device=self.device)

            raw_voices = []
            if hasattr(self.tts, "list_preset_voices"):
                raw_voices = self.tts.list_preset_voices() or []

            parsed: list[dict] = []
            for v in raw_voices:
                if isinstance(v, (tuple, list)) and len(v) >= 2:
                    parsed.append({"id": str(v[1]), "name": str(v[0])})
                elif isinstance(v, dict):
                    vid = str(v.get("id") or v.get("name") or "")
                    if vid:
                        parsed.append({"id": vid, "name": str(v.get("name") or vid)})
                elif isinstance(v, str) and v.strip():
                    parsed.append({"id": v.strip(), "name": v.strip()})

            self.voices = parsed
            self.default_voice = parsed[0]["id"] if parsed else None

            if self.device.startswith("cuda"):
                try:
                    eng = getattr(self.tts, "_get_batch_engine", lambda: None)()
                    if eng is not None and hasattr(eng, "warm_fused"):
                        eng.warm_fused(batch_sizes=(1,))
                except Exception:
                    pass

            print(f"[VieNeu Local] SAN SANG sau {time.time() - t0:.1f}s | {len(self.voices)} giong", flush=True)
        except Exception as e:
            self.error = f"{type(e).__name__}: {e}"
            print(f"[VieNeu Local] LOI NAP MODEL: {self.error}", flush=True)
            traceback.print_exc()
        finally:
            self.loading = False

    def _resolve_voice(self, voice_name: str | None):
        if not voice_name or voice_name == "default":
            voice_name = self.default_voice
        if not voice_name:
            return None
        if voice_name in self._voice_cache:
            return self._voice_cache[voice_name]
        if hasattr(self.tts, "get_preset_voice"):
            try:
                v = self.tts.get_preset_voice(voice_name)
                self._voice_cache[voice_name] = v
                return v
            except Exception:
                low = voice_name.strip().lower()
                for item in self.voices:
                    if item["id"].lower() == low or item["name"].lower() == low:
                        v = self.tts.get_preset_voice(item["id"])
                        self._voice_cache[voice_name] = v
                        return v
                if self.default_voice:
                    return self.tts.get_preset_voice(self.default_voice)
        return None

    def synthesize_wav(self, text: str, voice_name: str | None = None, temperature: float = 0.8) -> bytes:
        text = (text or "").strip()
        if not text:
            raise ValueError("Van ban trong")
        if self.loading:
            raise RuntimeError("Model dang khoi dong, vui long doi vai giay...")
        if self.error or self.tts is None:
            raise RuntimeError(self.error or "Model chua san sang")

        with self._lock:
            voice = self._resolve_voice(voice_name)
            if hasattr(self.tts, "infer_batch"):
                wavs = self.tts.infer_batch(
                    [text],
                    voice=voice,
                    temperature=float(temperature),
                    top_k=25,
                    top_p=0.95,
                    repetition_penalty=1.2,
                    max_chars=256,
                    apply_watermark=False,
                )
                audio = np.asarray(wavs[0], dtype=np.float32).reshape(-1)
            else:
                audio = np.asarray(self.tts.infer(text=text, voice=voice), dtype=np.float32).reshape(-1)

            sr = int(getattr(self.tts, "sample_rate", 24000))
            return float32_to_wav_bytes(audio, sr)


def float32_to_wav_bytes(samples: np.ndarray, sample_rate: int) -> bytes:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def make_handler(engine: VieNeuEngine):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def _cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

        def _send_json(self, status: int, data: dict) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0].rstrip("/") or "/"
            if path in ("/", "/health"):
                self._send_json(200, {
                    "ok": True,
                    "ready": engine.ready,
                    "loading": engine.loading,
                    "error": engine.error,
                    "device": engine.device,
                    "gpu": engine.gpu_name,
                    "sample_rate": int(getattr(engine.tts, "sample_rate", 0)) if engine.tts else 0,
                    "voices_count": len(engine.voices),
                    "default_voice": engine.default_voice,
                })
                return
            if path in ("/voices", "/v1/voices"):
                self._send_json(200, {
                    "ready": engine.ready,
                    "default_voice": engine.default_voice,
                    "voices": engine.voices,
                })
                return
            self._send_json(404, {"error": f"Not found: {path}"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0].rstrip("/")
            if path == "/shutdown":
                self._send_json(200, {"ok": True})
                threading.Thread(target=lambda: (time.sleep(0.15), os._exit(0)), daemon=True).start()
                return
            if path not in ("/v1/audio/speech", "/tts", "/synth"):
                self._send_json(404, {"error": f"Not found: {path}"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads((self.rfile.read(length) if length > 0 else b"{}").decode("utf-8"))
            except Exception as e:
                self._send_json(400, {"error": str(e)})
                return
            try:
                wav_bytes = engine.synthesize_wav(
                    text=str(payload.get("input") or payload.get("text") or ""),
                    voice_name=payload.get("voice") or None,
                    temperature=payload.get("temperature", 0.8),
                )
            except Exception as e:
                self._send_json(503 if engine.loading else 500, {"error": str(e)})
                return
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.end_headers()
            self.wfile.write(wav_bytes)

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--device", default=None)
    parser.add_argument("--mode", default="v3turbo")
    args = parser.parse_args()
    engine = VieNeuEngine(device=args.device, mode=args.mode)
    threading.Thread(target=engine.load, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), make_handler(engine))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == "__main__":
    main()
`;

  const NATIVE_HOST_PY = `"""Native Messaging Host cho ViệtVoice AI (bật/tắt VieNeu Local triệt để)."""
from __future__ import annotations

import json
import os
import struct
import subprocess
import sys
import time
import urllib.request

if os.name == "nt":
    import msvcrt
    msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
    msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PID_FILE = os.path.join(BASE_DIR, "server.pid")
LOG_FILE = os.path.join(BASE_DIR, "server.log")
SERVER_SCRIPT = os.path.join(BASE_DIR, "server.py")
PYTHONW = os.path.join(BASE_DIR, ".venv", "Scripts", "pythonw.exe")
PYTHON = os.path.join(BASE_DIR, ".venv", "Scripts", "python.exe")
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0 or msg_len > 1024 * 1024:
        return None
    return json.loads(sys.stdin.buffer.read(msg_len).decode("utf-8"))


def send_message(obj):
    encoded = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def is_alive(port=DEFAULT_PORT):
    try:
        with urllib.request.urlopen(f"http://{DEFAULT_HOST}:{port}/health", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def read_pid():
    try:
        return int(open(PID_FILE, encoding="utf-8").read().strip())
    except Exception:
        return None


def start_server(port=DEFAULT_PORT):
    if is_alive(port):
        return {"ok": True, "running": True, "alreadyRunning": True, "message": "Server dang chay san."}
    exe = PYTHONW if os.path.exists(PYTHONW) else PYTHON
    if not os.path.exists(exe):
        return {"ok": False, "message": f"Khong tim thay Python venv tai {exe}"}
    flags = (subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS | subprocess.CREATE_NO_WINDOW) if os.name == "nt" else 0
    log_f = open(LOG_FILE, "wb")
    try:
        proc = subprocess.Popen(
            [exe, SERVER_SCRIPT, "--host", DEFAULT_HOST, "--port", str(port)],
            cwd=BASE_DIR, stdin=subprocess.DEVNULL, stdout=log_f, stderr=subprocess.STDOUT,
            close_fds=True, creationflags=flags,
        )
    finally:
        log_f.close()
    try:
        open(PID_FILE, "w", encoding="utf-8").write(str(proc.pid))
    except Exception:
        pass
    for _ in range(15):
        if is_alive(port):
            return {"ok": True, "running": True, "pid": proc.pid, "message": "Da bat VieNeu Local Server..."}
        time.sleep(0.2)
    return {"ok": True, "running": True, "pid": proc.pid, "message": "Da gui lenh bat VieNeu Local Server..."}


def stop_server(port=DEFAULT_PORT):
    try:
        req = urllib.request.Request(f"http://{DEFAULT_HOST}:{port}/shutdown", data=b"{}", method="POST")
        urllib.request.urlopen(req, timeout=2.0).read()
        time.sleep(0.35)
    except Exception:
        pass
    pid = read_pid()
    if pid and os.name == "nt":
        try:
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW, timeout=5)
        except Exception:
            pass
    try:
        if os.path.exists(PID_FILE):
            os.remove(PID_FILE)
    except Exception:
        pass
    for _ in range(10):
        if not is_alive(port):
            return {"ok": True, "running": False, "message": "Da tat triet de (0 MB RAM/VRAM)."}
        time.sleep(0.2)
    return {"ok": False, "running": True, "message": "Khong tat duoc server."}


def main():
    msg = read_message()
    if not msg:
        return
    action = str(msg.get("action") or "status").lower()
    port = int(msg.get("port") or DEFAULT_PORT)
    try:
        if action == "start":
            res = start_server(port)
        elif action == "stop":
            res = stop_server(port)
        else:
            res = {"ok": True, "running": is_alive(port), "pid": read_pid()}
    except Exception as e:
        res = {"ok": False, "message": f"{type(e).__name__}: {e}"}
    send_message(res)


if __name__ == "__main__":
    main()
`;

  function toBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function buildSetupBat(extensionId) {
    const extId = String(extensionId || '').replace(/[^a-z]/gi, '');
    const serverB64 = toBase64Utf8(SERVER_PY);
    const hostB64 = toBase64Utf8(NATIVE_HOST_PY);

    return [
      '@echo off',
      'chcp 65001 >nul',
      'title Cai dat tu dong VieNeu Local Server - VietVoice AI',
      'echo ============================================================',
      'echo   CAI DAT TU DONG VIENEU LOCAL SERVER CHO VIETVOICE AI',
      'echo ============================================================',
      'echo.',
      'set "INSTALL_DIR=%LOCALAPPDATA%\\VietVoice-VieNeu-Local"',
      `set "EXT_ID=${extId}"`,
      'if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"',
      'cd /d "%INSTALL_DIR%"',
      '',
      'echo [1/5] Kiem tra cong cu uv (tu dong tai Python 3.12 neu may chua co)...',
      'where uv >nul 2>&1',
      'if errorlevel 1 (',
      '    echo Dang tai uv...',
      '    powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"',
      '    set "PATH=%USERPROFILE%\\.local\\bin;%USERPROFILE%\\.cargo\\bin;%PATH%"',
      ')',
      'where uv >nul 2>&1',
      'if errorlevel 1 (',
      '    echo [LOI] Khong cai duoc uv. Hay kiem tra ket noi mang va thu lai.',
      '    pause',
      '    exit /b 1',
      ')',
      '',
      'echo [2/5] Tao moi truong Python 3.12 rieng...',
      'if not exist ".venv\\Scripts\\python.exe" (',
      '    uv venv .venv --python 3.12',
      ')',
      '',
      'echo [3/5] Kiem tra card do hoa NVIDIA GPU va cai dat PyTorch + VieNeu...',
      'where nvidia-smi >nul 2>&1',
      'if %errorlevel%==0 (',
      '    echo -> Phat hien NVIDIA GPU! Dang cai PyTorch CUDA cu128...',
      '    uv pip install --python .venv\\Scripts\\python.exe torch torchaudio --index-url https://download.pytorch.org/whl/cu128',
      ') else (',
      '    echo -> Khong thay NVIDIA GPU, dang cai ban chay CPU...',
      '    uv pip install --python .venv\\Scripts\\python.exe torch torchaudio',
      ')',
      'uv pip install --python .venv\\Scripts\\python.exe vieneu transformers accelerate safetensors',
      'if errorlevel 1 (',
      '    echo [LOI] Cai dat thu vien that bai.',
      '    pause',
      '    exit /b 1',
      ')',
      '',
      'echo [4/5] Tao server.py, native_host va ket noi voi extension...',
      `powershell -NoProfile -Command "[IO.File]::WriteAllBytes('%INSTALL_DIR%\\server.py', [Convert]::FromBase64String('${serverB64}'))"`,
      `powershell -NoProfile -Command "[IO.File]::WriteAllBytes('%INSTALL_DIR%\\native_host.py', [Convert]::FromBase64String('${hostB64}'))"`,
      '',
      '> "%INSTALL_DIR%\\native_host.bat" (',
      '    echo @echo off',
      '    echo "%%~dp0.venv\\Scripts\\python.exe" "%%~dp0native_host.py"',
      ')',
      '',
      '> "%INSTALL_DIR%\\start-vieneu-local.bat" (',
      '    echo @echo off',
      '    echo chcp 65001 ^>nul',
      '    echo title VieNeu Local TTS Server',
      '    echo cd /d "%%~dp0"',
      '    echo ".venv\\Scripts\\python.exe" server.py --host 127.0.0.1 --port 8765',
      '    echo pause',
      ')',
      '',
      'powershell -NoProfile -Command "$m = @{ name = \'com.vietvoice.vieneu_local\'; description = \'VieNeu Local Controller for VietVoice AI\'; path = \'%INSTALL_DIR%\\native_host.bat\'; type = \'stdio\'; allowed_origins = @(\'chrome-extension://%EXT_ID%/\') } | ConvertTo-Json; [IO.File]::WriteAllText(\'%INSTALL_DIR%\\com.vietvoice.vieneu_local.json\', $m, (New-Object System.Text.UTF8Encoding $false))"',
      '',
      'reg add "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.vietvoice.vieneu_local" /ve /t REG_SZ /d "%INSTALL_DIR%\\com.vietvoice.vieneu_local.json" /f >nul',
      'reg add "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.vietvoice.vieneu_local" /ve /t REG_SZ /d "%INSTALL_DIR%\\com.vietvoice.vieneu_local.json" /f >nul',
      '',
      'echo [5/5] Khoi dong thu VieNeu Local Server lan dau de tai san model...',
      'start "" /B "%INSTALL_DIR%\\.venv\\Scripts\\pythonw.exe" "%INSTALL_DIR%\\server.py" --host 127.0.0.1 --port 8765',
      'echo.',
      'echo ============================================================',
      'echo   HOAN TAT! Ban da co the bat/tat VieNeu Local ngay trong',
      'echo   extension VietVoice AI (khong can mo lai file nay nua).',
      'echo ============================================================',
      'pause',
      ''
    ].join('\r\n');
  }

  function downloadSetupBat(extensionId) {
    const id = extensionId || (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';
    const content = buildSetupBat(id);
    const blob = new Blob([content], { type: 'application/x-bat;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'CaiDat-VieNeu-Local.bat';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  }

  root.VietVoiceInstaller = { buildSetupBat, downloadSetupBat };
})(typeof self !== 'undefined' ? self : this);
