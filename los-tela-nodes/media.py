"""ComfyUI 张量与磁盘文件之间的转换（torch / PIL / av 均为 ComfyUI 自带依赖）。"""

from __future__ import annotations

import base64
import io
import os
import uuid
import wave
from typing import Any


def temp_path(extension: str) -> str:
    """在 ComfyUI 临时目录里生成 ASCII 文件名（tela 按 ANSI 读路径，中文名会炸）。"""
    import folder_paths

    directory = folder_paths.get_temp_directory()
    os.makedirs(directory, exist_ok=True)
    return os.path.join(directory, f"tela-{uuid.uuid4().hex}{extension}")


def save_image_tensor(image: Any, path: str) -> str:
    """IMAGE 张量 [B,H,W,C] 或 [H,W,C]，取值 0–1 → PNG。"""
    import numpy as np
    from PIL import Image

    array = image.detach().cpu().numpy() if hasattr(image, "detach") else np.asarray(image)
    if array.ndim == 4:
        array = array[0]
    pixels = (np.clip(array[..., :3], 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    Image.fromarray(pixels, mode="RGB").save(path, format="PNG")
    return path


def save_mask_tensor(mask: Any, path: str) -> str:
    """MASK 张量 [B,H,W] 或 [H,W] → 8 位灰度 PNG（tela 读 RGB 亮度、忽略 alpha）。"""
    import numpy as np
    from PIL import Image

    array = mask.detach().cpu().numpy() if hasattr(mask, "detach") else np.asarray(mask)
    if array.ndim == 3:
        array = array[0]
    pixels = (np.clip(array, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    Image.fromarray(pixels, mode="L").save(path, format="PNG")
    return path


def save_audio(audio: dict, path: str) -> str:
    """ComfyUI AUDIO { waveform: [B,C,N], sample_rate } → 16 位 WAV。"""
    import numpy as np

    waveform = audio["waveform"]
    array = waveform.detach().cpu().numpy() if hasattr(waveform, "detach") else np.asarray(waveform)
    if array.ndim == 3:
        array = array[0]
    if array.ndim == 1:
        array = array[None, :]
    samples = (np.clip(array, -1.0, 1.0) * 32767.0).astype("<i2")
    with wave.open(path, "wb") as handle:
        handle.setnchannels(samples.shape[0])
        handle.setsampwidth(2)
        handle.setframerate(int(audio["sample_rate"]))
        handle.writeframes(samples.T.tobytes())
    return path


def save_video(video: Any, path: str) -> str:
    """ComfyUI VIDEO 对象 → 磁盘文件（供后端当参考视频用）。"""
    video.save_to(path)
    return path


def load_image(path: str) -> Any:
    """磁盘图片 → IMAGE 张量 [1,H,W,3]，取值 0–1。"""
    import numpy as np
    import torch
    from PIL import Image, ImageOps

    with Image.open(path) as handle:
        pixels = np.array(ImageOps.exif_transpose(handle).convert("RGB")).astype(np.float32) / 255.0
    return torch.from_numpy(pixels).unsqueeze(0)


def first_video_frame(path: str) -> Any:
    """取视频第一帧 → IMAGE 张量 [1,H,W,3]（用 PyAV，不整段解码）。"""
    import av
    import numpy as np
    import torch

    with av.open(path) as container:
        for frame in container.decode(video=0):
            pixels = frame.to_ndarray(format="rgb24").astype(np.float32) / 255.0
            return torch.from_numpy(pixels).unsqueeze(0)
    raise ValueError(f"视频没有可解码的帧：{path}")


def extract_video_audio(path: str) -> dict | None:
    """解码第一条音轨，保留原始声道顺序和采样率。"""
    import av
    import numpy as np
    import torch

    with av.open(path) as container:
        if not container.streams.audio:
            return None
        # fltp 是平面 float32，每行对应一个声道。
        resampler = av.AudioResampler(format="fltp")
        chunks = []
        for frame in container.decode(audio=0):
            for converted in resampler.resample(frame):
                chunks.append(converted.to_ndarray())
                sample_rate = converted.sample_rate
        if not chunks:
            return None
        chunks.extend(frame.to_ndarray() for frame in resampler.resample(None))
    waveform = torch.from_numpy(np.concatenate(chunks, axis=1)).unsqueeze(0)
    return {"waveform": waveform, "sample_rate": sample_rate}


def pil_from_data_url(data_url: str) -> Any:
    """后端 SSE preview 的 dataURL → PIL.Image。"""
    from PIL import Image

    payload = data_url.split(",", 1)[1] if "," in data_url else data_url
    return Image.open(io.BytesIO(base64.b64decode(payload)))
