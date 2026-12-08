"""零依赖的 Tela WebUI 后端 HTTP 客户端（只用标准库）。

后端契约见 server/src/routes/index.ts：
  GET  /api/health | /api/doctor | /api/config | /api/models | /api/refmods
  POST /api/uploads | /api/jobs | /api/refmods | /api/vram/free
  GET  /api/jobs/:id/stream (SSE) | /api/outputs/:filename
"""

from __future__ import annotations

import json
import os
import queue
import shutil
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from typing import Any, Callable, Iterator

DEFAULT_BASE_URL = os.environ.get("TELA_WEBUI_URL", "http://127.0.0.1:3001").rstrip("/")


class TelaApiError(RuntimeError):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def _read_error(error: urllib.error.HTTPError) -> str:
    detail = error.read().decode("utf-8", "replace")
    try:
        parsed = json.loads(detail)
    except json.JSONDecodeError:
        return detail.strip() or error.reason
    if isinstance(parsed, dict) and isinstance(parsed.get("message"), str):
        return parsed["message"]
    return detail.strip() or error.reason


class TelaClient:
    def __init__(self, base_url: str | None = None, timeout: float = 30.0):
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self.timeout = timeout

    def _url(self, path: str) -> str:
        return f"{self.base_url}{path}"

    def request_json(self, method: str, path: str, payload: Any = None, timeout: float | None = None) -> Any:
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self._url(path), data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=timeout or self.timeout) as response:
                body = response.read()
        except urllib.error.HTTPError as error:
            raise TelaApiError(f"{method} {path} 失败（HTTP {error.code}）：{_read_error(error)}", error.code) from None
        except urllib.error.URLError as error:
            raise TelaApiError(f"无法连接 Tela WebUI 后端 {self.base_url}：{error.reason}") from None
        if not body:
            return None
        try:
            return json.loads(body)
        except json.JSONDecodeError:
            raise TelaApiError(f"{method} {path} 返回了非 JSON 内容") from None

    # ---- 只读信息 ----

    def health(self) -> dict:
        return self.request_json("GET", "/api/health")

    def doctor(self) -> dict:
        return self.request_json("GET", "/api/doctor", timeout=120.0)

    def config(self) -> dict:
        return self.request_json("GET", "/api/config")

    def models(self) -> dict:
        return self.request_json("GET", "/api/models")

    # ---- 媒体上传 ----

    def upload(self, path: str, filename: str | None = None, content_type: str = "application/octet-stream") -> dict:
        """把本地文件上传到后端 uploads 目录，返回 { id, filename, absPath, kind, ... }。

        后端会强制改存为 <uuid>.<ext>，因此中文原名不会进入 tela 的命令行路径。
        """
        filename = filename or os.path.basename(path)
        boundary = uuid.uuid4().hex
        head = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8")
        tail = f"\r\n--{boundary}--\r\n".encode("utf-8")
        handle, body_path = tempfile.mkstemp(prefix="tela-upload-", suffix=".body")
        os.close(handle)
        try:
            with open(body_path, "wb") as body:
                body.write(head)
                with open(path, "rb") as source:
                    shutil.copyfileobj(source, body, length=4 * 1024 * 1024)
                body.write(tail)
            size = os.path.getsize(body_path)
            with open(body_path, "rb") as body:
                request = urllib.request.Request(
                    self._url("/api/uploads"), data=body, method="POST",
                    headers={
                        "Content-Type": f"multipart/form-data; boundary={boundary}",
                        "Content-Length": str(size),
                        "Accept": "application/json",
                    },
                )
                try:
                    with urllib.request.urlopen(request, timeout=max(self.timeout, 300.0)) as response:
                        return json.loads(response.read())
                except urllib.error.HTTPError as error:
                    raise TelaApiError(f"上传 {filename} 失败（HTTP {error.code}）：{_read_error(error)}", error.code) from None
                except urllib.error.URLError as error:
                    raise TelaApiError(f"上传 {filename} 失败：{error.reason}") from None
        finally:
            try:
                os.remove(body_path)
            except OSError:
                pass

    # ---- 任务 ----

    def submit_job(self, request: dict) -> dict:
        result = self.request_json("POST", "/api/jobs", request)
        if not isinstance(result, dict) or not isinstance(result.get("job"), dict):
            raise TelaApiError("后端没有返回任务记录")
        return result["job"]

    def get_job(self, job_id: str) -> dict | None:
        for job in self.request_json("GET", "/api/jobs").get("jobs", []):
            if job.get("id") == job_id:
                return job
        return None

    def cancel_job(self, job_id: str) -> None:
        try:
            self.request_json("POST", f"/api/jobs/{job_id}/cancel")
        except TelaApiError:
            pass

    def stream_job(self, job_id: str, idle_timeout: float = 1.0) -> Iterator[tuple[str, dict]]:
        """订阅任务 SSE。空闲时产出 ('__idle__', {})，让调用方有机会响应中断。"""
        events: queue.Queue = queue.Queue()
        stop = threading.Event()
        holder: dict[str, Any] = {}

        def reader() -> None:
            try:
                request = urllib.request.Request(
                    self._url(f"/api/jobs/{job_id}/stream"),
                    headers={"Accept": "text/event-stream"}, method="GET",
                )
                response = urllib.request.urlopen(request, timeout=None)
                holder["response"] = response
                event: str | None = None
                data: list[str] = []
                for raw in response:
                    if stop.is_set():
                        break
                    line = raw.decode("utf-8", "replace").rstrip("\r\n")
                    if not line:
                        if event and data:
                            try:
                                payload = json.loads("\n".join(data))
                            except json.JSONDecodeError:
                                payload = {}
                            events.put((event, payload if isinstance(payload, dict) else {}))
                        event, data = None, []
                    elif line.startswith("event:"):
                        event = line[6:].strip()
                    elif line.startswith("data:"):
                        data.append(line[5:].strip())
            except Exception as error:  # 连接断开等
                events.put(("__error__", {"message": f"任务流中断：{error}"}))
            finally:
                events.put(("__end__", {}))

        thread = threading.Thread(target=reader, name=f"tela-sse-{job_id}", daemon=True)
        thread.start()
        try:
            while True:
                try:
                    event, payload = events.get(timeout=idle_timeout)
                except queue.Empty:
                    yield ("__idle__", {})
                    continue
                if event == "__end__":
                    return
                if event == "__error__":
                    raise TelaApiError(payload.get("message", "任务流中断"))
                yield (event, payload)
                if event in ("done", "error"):
                    return
        finally:
            stop.set()
            response = holder.get("response")
            if response is not None:
                try:
                    response.close()
                except Exception:
                    pass

    def download_output(self, filename: str, destination: str) -> str:
        request = urllib.request.Request(self._url(f"/api/outputs/{filename}"), method="GET")
        try:
            with urllib.request.urlopen(request, timeout=max(self.timeout, 300.0)) as response, open(destination, "wb") as target:
                shutil.copyfileobj(response, target, length=4 * 1024 * 1024)
        except urllib.error.HTTPError as error:
            raise TelaApiError(f"下载成片 {filename} 失败（HTTP {error.code}）：{_read_error(error)}", error.code) from None
        except urllib.error.URLError as error:
            raise TelaApiError(f"下载成片 {filename} 失败：{error.reason}") from None
        return destination

    # ---- RefMod / 显存 ----

    def list_refmods(self) -> list[dict]:
        result = self.request_json("GET", "/api/refmods")
        refmods = result.get("refmods") if isinstance(result, dict) else None
        return refmods if isinstance(refmods, list) else []

    def create_refmod(self, payload: dict, overwrite: bool = False) -> dict:
        name = payload.get("name")
        if overwrite and isinstance(name, str) and name:
            try:
                return self.request_json("PUT", f"/api/refmods/{name}", payload)["refmod"]
            except TelaApiError as error:
                if error.status != 404:
                    raise
        return self.request_json("POST", "/api/refmods", payload)["refmod"]

    def free_vram(self) -> dict:
        try:
            return self.request_json("POST", "/api/vram/free")
        except TelaApiError as error:
            if error.status == 409:
                raise TelaApiError("有渲染任务正在运行，无法释放显存") from None
            raise


_cache: dict[str, tuple[float, Any]] = {}
_cache_lock = threading.Lock()


def cached(key: str, ttl: float, loader: Callable[[], Any]) -> Any:
    """给下拉列表用的短 TTL 缓存：object_info 每次刷新都会重新拉取后端。"""
    now = time.monotonic()
    with _cache_lock:
        entry = _cache.get(key)
        if entry and now - entry[0] < ttl:
            return entry[1]
    value = loader()
    with _cache_lock:
        _cache[key] = (time.monotonic(), value)
    return value
