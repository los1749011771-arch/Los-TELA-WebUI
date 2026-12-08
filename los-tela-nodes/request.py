"""把节点控件的值翻译成 Tela WebUI 的 RenderRequest，并镜像后端校验规则。

纯标准库，不依赖 ComfyUI，方便单独测试。规则对应 server/src/tela-args.ts 与
web/src/lib/math.ts。
"""

from __future__ import annotations

import math
import re
from typing import Any

MODES = ["T2VA", "FL2VA", "Ref2VA", "H3-Image"]
SAMPLERS = [
    "lcm", "euler", "piflow", "res_multistep", "er_sde", "euler_ancestral",
    "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_3m_sde",
]
QUANTS = ["auto", "nvfp4", "nvfp4a8", "w4a8", "int8", "bf16"]
VRAM_BUDGETS = ["auto", "6gb", "8gb", "12gb", "16gb", "24gb"]
STEP_CACHES = ["off", "reuse", "tea", "taylor"]
PIX_FMTS = ["yuv420p", "yuv444p"]
AUDIO_MODES = ["forced", "generate", "none", "path"]
DIFFUSION_MODES = ["auto", "on", "off"]
LORA_MODES = ["fold", "branch", "ref"]
RETENTIONS = ["fully_preserved", "partially_preserved", "attribute_transfer", "weak_reference"]
WINDOW_PRESETS = ["auto", "single", "balanced", "smooth", "custom"]

AUTO = "(自动)"
NONE = "(关闭)"
DEFAULT = "(默认)"
MAX_SEED = 2_147_483_647
MAX_SHOTS = 32
FPS = 24

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
AUDIO_EXTENSIONS = {".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".aiff"}
REF_MOD_NAME = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
PRINTABLE_ASCII = re.compile(r"^[\x20-\x7E]*$")
REF_MOD_SIZE = re.compile(r"^(?:[1-9]\d*x[1-9]\d*|\d+(?:\.\d+)?mp)$", re.IGNORECASE)


def media_kind(path: str) -> str | None:
    extension = path[path.rfind("."):].lower() if "." in path else ""
    if extension in IMAGE_EXTENSIONS:
        return "image"
    if extension in VIDEO_EXTENSIONS:
        return "video"
    if extension in AUDIO_EXTENSIONS:
        return "audio"
    return None


def _round_half_up(value: float) -> int:
    return int(math.floor(value + 0.5))


def align_frames(frames: float, mode: str | None = None) -> int:
    """视频帧数必须满足 17k + 5；H3-Image 固定 1 帧。"""
    if mode == "H3-Image":
        return 1
    return 5 + 17 * max(0, _round_half_up((frames - 5) / 17))


def seconds_to_frames(seconds: float, mode: str | None = None, fps: int = FPS) -> int:
    return align_frames(_round_half_up(max(0.0, seconds) * fps), mode)


def frames_to_seconds(frames: int, fps: int = FPS) -> float:
    return frames / fps


def align_size(width: int, height: int) -> tuple[int, int]:
    """tela 只接受 32 的倍数；分辨率选择器给的值就近吸附到 32 网格（最小 32）。"""
    def grid(pixels: float) -> int:
        return max(1, _round_half_up(pixels / 32)) * 32

    return grid(width), grid(height)


def estimate_windows(total_frames: int, window_frames: int | None, overlap: int | None) -> int | None:
    if window_frames is None:
        return None
    if window_frames <= 0 or window_frames >= total_frames:
        return 1
    stride = max(1, window_frames - min(overlap or 0, window_frames - 1))
    return 1 + math.ceil((total_frames - window_frames) / stride)


def resolve_window_preset(
    preset: str, frames: int, custom_frames: int | None = None, custom_overlap: int | None = None,
) -> tuple[int | None, int | None]:
    """镜像 web/src/lib/math.ts 的 resolveWindowPreset，返回 (windowFrames, windowOverlap)。"""
    if preset == "single":
        return frames, 0
    if preset == "balanced":
        return (None, None) if frames <= 124 else (124, 17)
    if preset == "smooth":
        return (None, None) if frames <= 158 else (158, 34)
    if preset == "custom":
        return custom_frames, custom_overlap
    return None, None


def _visual_refs(refs: list[dict]) -> bool:
    return any(ref.get("kind") != "audio" for ref in refs)


def build_shot(
    prompt: str,
    prompt_neg: str = "",
    seconds: float = 5.0,
    seed: int | None = None,
    cfg: float | None = None,
    chain: bool = False,
) -> dict:
    """seed / cfg / promptNeg 省略时由后端沿用顶层 --seed / --cfg / --prompt-neg。"""
    if not prompt.strip():
        raise ValueError("镜头提示词不能为空")
    shot: dict[str, Any] = {"prompt": prompt}
    if prompt_neg.strip():
        shot["promptNeg"] = prompt_neg
    shot["frames"] = seconds_to_frames(seconds)
    if seed is not None:
        shot["seed"] = int(seed)
    if cfg is not None:
        shot["cfg"] = float(cfg)
    shot["chain"] = bool(chain)
    return shot


def normalize_shots(shots: list[dict] | None) -> list[dict] | None:
    if not shots:
        return None
    if len(shots) > MAX_SHOTS:
        raise ValueError(f"分镜最多 {MAX_SHOTS} 个镜头")
    result: list[dict] = []
    for index, shot in enumerate(shots):
        if not str(shot.get("prompt", "")).strip():
            raise ValueError(f"镜头 {index + 1} 的提示词不能为空")
        frames = shot.get("frames")
        if frames is not None and (frames < 5 or (frames - 5) % 17):
            raise ValueError(f"镜头 {index + 1} 的帧数必须满足 17k + 5")
        normalized = dict(shot)
        # 镜头 1 没有上一镜，衔接恒为 false（与 WebUI 一致）。
        normalized["chain"] = index > 0 and bool(shot.get("chain"))
        result.append(normalized)
    return result


def build_render_request(values: dict) -> dict:
    """values 由 Tela 渲染节点组装；返回可直接 POST /api/jobs 的请求体。"""
    mode = values["mode"]
    if mode not in MODES:
        raise ValueError(f"未知模式：{mode}")

    shots = normalize_shots(values.get("shots"))
    if mode == "H3-Image" and shots:
        raise ValueError("H3-Image 不支持多镜头分镜")

    prompt = values.get("prompt") or ""
    if not prompt.strip() and not shots:
        raise ValueError("提示词不能为空（有多镜头分镜时可留空）")

    width, height = align_size(int(values.get("width", 1280)), int(values.get("height", 704)))

    shot_frames = [shot["frames"] for shot in shots or [] if shot.get("frames")]
    if mode == "H3-Image":
        frames = 1
    elif shot_frames:
        # 分镜模式下每镜时长的取最长一镜：顶层 --frames 只做兜底，窗口预设也按单镜长度判断。
        frames = max(shot_frames)
    else:
        frames = seconds_to_frames(float(values.get("seconds", 5.0)))
    if mode != "H3-Image" and (frames < 5 or (frames - 5) % 17):
        raise ValueError(f"视频帧数必须满足 17k + 5（当前 {frames}）")

    refs: list[dict] = list(values.get("refs") or [])
    for ref in refs:
        kind = media_kind(ref.get("absPath", ""))
        if kind is None:
            raise ValueError(f"参考素材扩展名不受支持：{ref.get('absPath')}")
        ref["kind"] = kind

    first_frame = values.get("firstFrame")
    last_frame = values.get("lastFrame")
    inpaint = values.get("inpaint") or {}
    canvas = inpaint.get("canvas")
    mask = inpaint.get("mask")
    refmods = list(values.get("refmods") or [])
    loras = list(values.get("loras") or [])

    if mode == "FL2VA":
        if not first_frame:
            raise ValueError("FL2VA 必须提供首帧")
        if _visual_refs(refs):
            raise ValueError("FL2VA 不能同时使用图片/视频参考（首尾帧与参考互斥）")
    elif first_frame or last_frame:
        raise ValueError("首帧/尾帧只在 FL2VA 模式可用")
    if mode == "T2VA" and _visual_refs(refs):
        raise ValueError("T2VA 不能使用图片/视频参考")
    if mode == "Ref2VA" and not _visual_refs(refs) and not refmods and not canvas:
        raise ValueError("Ref2VA 需要至少一张图片/视频参考、一个 RefMod 或底图（canvas）")
    if mask and not canvas:
        raise ValueError("遮罩必须配合底图（canvas）")
    if inpaint.get("facefix") and not (canvas and mask):
        raise ValueError("高清修脸需要同时提供底图和遮罩")
    if mode == "H3-Image":
        for path in (canvas, (mask or {}).get("absPath")):
            if path and media_kind(path) != "image":
                raise ValueError("H3-Image 的底图和遮罩只能是图片")

    for refmod in refmods:
        if not refmod.get("absPath", "").lower().endswith(".safetensors"):
            raise ValueError(f"RefMod 必须是 .safetensors 文件：{refmod.get('absPath')}")
        strength = refmod.get("strength")
        if strength is not None and not 0 <= float(strength) <= 1:
            raise ValueError("RefMod 强度必须在 0–1 之间")
        copies = refmod.get("copies")
        if copies is not None and not 1 <= int(copies) <= 10:
            raise ValueError("RefMod 份数必须在 1–10 之间")

    request: dict[str, Any] = {
        "mode": mode,
        "prompt": prompt,
        "width": width,
        "height": height,
        "frames": frames,
    }
    if values.get("negativePrompt"):
        request["negativePrompt"] = values["negativePrompt"]
    if shots:
        request["shots"] = shots
    if refs:
        request["refs"] = refs
    if first_frame:
        request["firstFrame"] = first_frame
    if last_frame:
        request["lastFrame"] = last_frame
    if loras:
        request["loras"] = loras
    if refmods:
        request["refmods"] = refmods
    if canvas:
        request["canvas"] = canvas
    if mask:
        request["mask"] = mask
    for key in ("denoise", "diffDiffusion", "facefix"):
        if inpaint.get(key) is not None:
            request[key] = inpaint[key]

    model = values.get("model") or {}
    for key in ("checkpoint", "textEncoder", "videoVae", "audioVae", "imageVae", "quant", "spark", "stepCache", "vramBudget"):
        if model.get(key):
            request[key] = model[key]

    window_frames, window_overlap = resolve_window_preset(
        model.get("windowPreset", "auto"), frames,
        model.get("windowFrames"), model.get("windowOverlap"),
    )
    if window_frames is not None:
        request["windowFrames"] = window_frames
    if window_overlap is not None:
        request["windowOverlap"] = window_overlap

    sampler = values.get("sampler")
    if sampler and sampler != DEFAULT:
        request["sampler"] = sampler
    if int(values.get("steps") or 0) > 0:
        request["steps"] = int(values["steps"])
    if float(values.get("cfg") or 0) > 0:
        request["cfg"] = float(values["cfg"])
    seed = int(values.get("seed", -1))
    request["seed"] = seed if seed >= 0 else -1
    if values.get("crf") is not None:
        request["crf"] = int(values["crf"])
    if values.get("pixFmt") and values["pixFmt"] != DEFAULT:
        request["pixFmt"] = values["pixFmt"]

    audio_mode = values.get("audioMode", "none")
    audio_path = (values.get("audioPath") or "").strip()
    if audio_mode == "path":
        if not audio_path:
            raise ValueError("音频模式选了“指定文件”，但没有填路径")
        if media_kind(audio_path) != "audio":
            raise ValueError(f"音频路径扩展名不受支持：{audio_path}")
        request["audio"] = audio_path
    elif audio_mode in AUDIO_MODES:
        request["audio"] = audio_mode

    return request


def build_refmod_payload(
    name: str,
    refs: list[dict],
    concept: str = "",
    description: str = "",
    retention: str = DEFAULT,
    size: str = "",
    dtype: str = DEFAULT,
    mask: str | None = None,
) -> dict:
    if not REF_MOD_NAME.match(name):
        raise ValueError("RefMod 名称只能包含字母、数字、下划线和连字符（1–64 位）")
    if not refs:
        raise ValueError("制作 RefMod 至少需要一张参考图")
    if description and not PRINTABLE_ASCII.match(description):
        raise ValueError("RefMod 描述只能使用可打印 ASCII 字符（tela 命令行参数按 ANSI 读取）")
    if concept and not PRINTABLE_ASCII.match(concept):
        raise ValueError("RefMod 概念只能使用可打印 ASCII 字符")
    if size and not REF_MOD_SIZE.match(size):
        raise ValueError(f"RefMod 尺寸格式应为 WxH 或 Xmp：{size}")
    payload: dict[str, Any] = {"name": name, "refs": refs}
    if concept:
        payload["concept"] = concept
    if description:
        payload["description"] = description
    if retention and retention != DEFAULT:
        payload["retention"] = retention
    if size:
        payload["size"] = size
    if dtype and dtype != DEFAULT:
        payload["dtype"] = dtype
    if mask:
        payload["mask"] = mask
    return payload
