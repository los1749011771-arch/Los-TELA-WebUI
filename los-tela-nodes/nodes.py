"""Tela WebUI 的 ComfyUI 节点（路线 B：节点只做“表单 → JSON”，重活交给 WebUI 后端）。

所有节点都通过 /api/jobs 提交渲染，后端负责校验、参数翻译、模型桥接、分镜 JSON、
进度解析与成片落盘，因此功能与 WebUI 保持一致。
"""

from __future__ import annotations

import os
from typing import Any

import comfy.utils
from comfy.model_management import throw_exception_if_processing_interrupted
from comfy_api.latest import ComfyExtension, InputImpl, io
from comfy_api.latest._io import _DynamicGroup

from . import media
from . import request as tela
from .tela_client import DEFAULT_BASE_URL, TelaApiError, TelaClient, cached

CATEGORY = "Tela WebUI"

TelaModel = io.Custom("TELA_MODEL")
TelaLoras = io.Custom("TELA_LORAS")
TelaRefMods = io.Custom("TELA_REFMODS")
TelaShots = io.Custom("TELA_SHOTS")
TelaInpaint = io.Custom("TELA_INPAINT")

AUTO = tela.AUTO
NONE = tela.NONE
DEFAULT = tela.DEFAULT
SCHEMA_TTL = 10.0

MAX_REF_IMAGES = 10
MAX_REF_VIDEOS = 4
MAX_REF_AUDIOS = 4


# ---------------------------------------------------------------- 下拉列表（schema 期拉取后端）

def _schema_fetch(key: str, loader) -> dict:
    """object_info 每次刷新都会重跑 define_schema；成功和失败都缓存，避免后端离线时反复超时。"""

    def attempt() -> dict:
        try:
            return {"ok": True, "value": loader()}
        except TelaApiError as error:
            return {"ok": False, "error": str(error)}

    return cached(key, SCHEMA_TTL, attempt)


def _schema_models() -> dict | None:
    result = _schema_fetch("models", lambda: TelaClient(timeout=8.0).models())
    return result["value"] if result["ok"] else None


def _schema_refmods() -> list[dict]:
    result = _schema_fetch("refmods", lambda: TelaClient(timeout=5.0).list_refmods())
    return result["value"] if result["ok"] else []


def _asset_labels(models: dict, category: str) -> dict[str, str]:
    """展示名 → 绝对路径。checkpoint 额外标注视频/图片分组，重名时加序号。"""
    labels: dict[str, str] = {}
    for asset in models.get(category, []) or []:
        label = asset.get("displayName") or os.path.basename(asset["absPath"])
        if category == "checkpoints":
            group = {"video": "视频", "image": "图片"}.get(asset.get("group"), "通用")
            label = f"{group} · {label}"
        unique = label
        index = 2
        while unique in labels:
            unique = f"{label} ({index})"
            index += 1
        labels[unique] = asset["absPath"]
    return labels


def _asset_options(models: dict | None, category: str) -> list[str]:
    return [AUTO, *_asset_labels(models or {}, category)]


def _resolve_asset(client: TelaClient, category: str, label: str) -> str | None:
    if not label or label == AUTO:
        return None
    labels = _asset_labels(client.models(), category)
    if label not in labels:
        raise ValueError(f"后端模型列表里没有“{label}”，请刷新节点定义或检查后端模型目录")
    return labels[label]


# ---------------------------------------------------------------- 媒体上传

def _upload(client: TelaClient, path: str, leftovers: list[str]) -> str:
    """上传后返回后端侧的绝对路径（ASCII 安全），并登记临时文件待清理。"""
    leftovers.append(path)
    return client.upload(path)["absPath"]


def _upload_tensor(client: TelaClient, tensor: Any, saver, leftovers: list[str]) -> str:
    path = media.temp_path(".png")
    saver(tensor, path)
    return _upload(client, path, leftovers)


def _upload_path(client: TelaClient, path: str, leftovers: list[str]) -> str:
    path = path.strip().strip('"')
    if not os.path.isabs(path):
        raise ValueError(f"参考素材必须是绝对路径：{path}")
    if not os.path.isfile(path):
        raise ValueError(f"参考素材不存在：{path}")
    return _upload(client, path, leftovers)


def _cleanup(leftovers: list[str]) -> None:
    for path in leftovers:
        try:
            os.remove(path)
        except OSError:
            pass


def _slot_values(slots: dict | None) -> list[Any]:
    """Autogrow 槽位 {ref_image_0: 值, ...} → 按编号排序的已连接值（未连接的槽位值为 None）。"""
    if not slots:
        return []

    def order(name: str) -> tuple[int, str]:
        suffix = name.rsplit("_", 1)[-1]
        return (int(suffix), "") if suffix.isdigit() else (0, name)

    return [slots[name] for name in sorted(slots, key=order) if slots[name] is not None]


def _image_batch(tensor: Any) -> list[Any]:
    """IMAGE [B,H,W,C] → 逐张；[H,W,C] → 单张。"""
    return [tensor[index] for index in range(tensor.shape[0])] if tensor.ndim == 4 else [tensor]


def _preview_tuple(data_url: str | None):
    if not data_url:
        return None
    try:
        return ("JPEG", media.pil_from_data_url(data_url).convert("RGB"), 512)
    except Exception:
        return None


def _resolve_output(client: TelaClient, job: dict) -> str:
    path = job.get("outputPath")
    if path and os.path.isfile(path):
        return path
    filename = job.get("outputFilename")
    if not filename:
        raise RuntimeError("任务记录里没有成片文件名")
    import folder_paths

    directory = os.path.join(folder_paths.get_output_directory(), "tela")
    os.makedirs(directory, exist_ok=True)
    return client.download_output(filename, os.path.join(directory, filename))


# ---------------------------------------------------------------- 节点

class TelaWebUIModels(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        models = _schema_models()
        return io.Schema(
            node_id="TelaWebUIModels",
            display_name="Tela 模型与加速",
            category=CATEGORY,
            description="选择底模/文本编码器/VAE 与量化、Spark、步间缓存、显存预算、分窗预设。留“(自动)”则用后端默认。",
            inputs=[
                io.Combo.Input("checkpoint", options=_asset_options(models, "checkpoints"), default=AUTO),
                io.Combo.Input("text_encoder", options=_asset_options(models, "textEncoders"), default=AUTO),
                io.Combo.Input("video_vae", options=_asset_options(models, "videoVaes"), default=AUTO),
                io.Combo.Input("audio_vae", options=_asset_options(models, "audioVaes"), default=AUTO),
                io.Combo.Input("image_vae", options=[AUTO, NONE, *_asset_options(models, "imageVaes")[1:]], default=AUTO),
                io.Combo.Input("quant", options=tela.QUANTS, default="auto",
                              tooltip="RTX 50 / sm_120 禁止 w4a4 与 vae-video-dec=int4，已在选项里剔除"),
                io.Combo.Input("spark", options=[DEFAULT, "on", "off"], default=DEFAULT),
                io.Combo.Input("step_cache", options=[DEFAULT, *tela.STEP_CACHES], default=DEFAULT),
                io.Combo.Input("vram_budget", options=[DEFAULT, *tela.VRAM_BUDGETS], default=DEFAULT),
                io.DynamicCombo.Input(
                    "window_preset",
                    tooltip="分窗预设：auto 交给引擎；single 强制单窗；balanced / smooth 按帧数自动切窗；"
                            "custom 才需要自己填窗口帧数和重叠",
                    options=[
                        io.DynamicCombo.Option(preset, [
                            io.Int.Input("window_frames", default=124, min=0, max=4096, step=1,
                                         tooltip="每个窗口的帧数，0 表示交给引擎"),
                            io.Int.Input("window_overlap", default=17, min=0, max=512, step=1,
                                         tooltip="相邻窗口的重叠帧数"),
                        ] if preset == "custom" else [])
                        for preset in tela.WINDOW_PRESETS
                    ],
                ),
                io.String.Input("server_url", default=DEFAULT_BASE_URL),
            ],
            outputs=[TelaModel.Output(display_name="模型")],
        )

    @classmethod
    def execute(cls, server_url, checkpoint, text_encoder, video_vae, audio_vae, image_vae,
                quant, spark, step_cache, vram_budget, window_preset):
        client = TelaClient(server_url)
        model: dict[str, Any] = {}
        for key, category, label in (
            ("checkpoint", "checkpoints", checkpoint),
            ("textEncoder", "textEncoders", text_encoder),
            ("videoVae", "videoVaes", video_vae),
            ("audioVae", "audioVaes", audio_vae),
        ):
            path = _resolve_asset(client, category, label)
            if path:
                model[key] = path
        if image_vae == NONE:
            model["imageVae"] = "off"
        else:
            path = _resolve_asset(client, "imageVaes", image_vae)
            if path:
                model["imageVae"] = path
        if quant != "auto":
            model["quant"] = quant
        if spark != DEFAULT:
            model["spark"] = spark
        if step_cache != DEFAULT:
            model["stepCache"] = step_cache
        if vram_budget != DEFAULT:
            model["vramBudget"] = vram_budget
        # DynamicCombo 传入的是字典：选中项在 window_preset 键下，选中项自带的控件按自己的 id 平铺。
        preset = window_preset["window_preset"]
        model["windowPreset"] = preset
        if preset == "custom":
            frames = window_preset.get("window_frames")
            model["windowFrames"] = frames if frames else None
            model["windowOverlap"] = window_preset.get("window_overlap")
        return io.NodeOutput(model)


class TelaWebUILoraStack(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        models = _schema_models()
        return io.Schema(
            node_id="TelaWebUILoraStack",
            display_name="Tela LoRA 堆叠",
            category=CATEGORY,
            description="一行一个 LoRA（开关 / 文件 / 强度 / 模式），点“添加”继续加行。"
                        "没选文件或关掉开关的行会被跳过；一个 LoRA 都没有时后端显式传 --lora none。",
            inputs=[
                _DynamicGroup.Input(
                    "loras",
                    template=[
                        io.Combo.Input("lora", options=_asset_options(models, "loras"), default=AUTO,
                                       tooltip="后端模型目录里白名单内的 H3 LoRA；留“(自动)”表示这一行不挂 LoRA"),
                        io.Float.Input("strength", default=1.0, min=-2.0, max=2.0, step=0.05,
                                       tooltip="LoRA 强度，0 等于不生效"),
                        io.Combo.Input("mode", options=[DEFAULT, *tela.LORA_MODES], default=DEFAULT,
                                       tooltip="fold / branch / ref，留“(默认)”由引擎决定"),
                        io.Boolean.Input("enabled", default=True, label_on="启用", label_off="跳过",
                                         tooltip="关掉这一行就跳过它，不改文件也不改强度"),
                    ],
                    min=1, max=20, group_name="LoRA",
                    tooltip="每行一个 LoRA，顺序即传给 tela 的 --lora 顺序",
                ),
                io.Boolean.Input("toggle_all", default=True, label_on="全部启用", label_off="全部跳过",
                                 tooltip="关闭后所有行都不生效"),
                io.String.Input("server_url", default=DEFAULT_BASE_URL),
            ],
            outputs=[TelaLoras.Output(display_name="LoRA 列表")],
        )

    @classmethod
    def execute(cls, server_url, toggle_all=True, loras=None):
        client = TelaClient(server_url)
        labels = _asset_labels(client.models(), "loras")
        stack: list[dict[str, Any]] = []
        for row in loras or []:
            label = row.get("lora")
            if not toggle_all or not row.get("enabled", True) or not label or label == AUTO:
                continue
            if label not in labels:
                raise ValueError(f"后端模型列表里没有“{label}”，请刷新节点定义或检查后端模型目录")
            entry: dict[str, Any] = {
                "absPath": labels[label],
                "strength": float(row["strength"] if row.get("strength") is not None else 1.0),
            }
            mode = row.get("mode")
            if mode and mode != DEFAULT:
                entry["mode"] = mode
            stack.append(entry)
        return io.NodeOutput(stack)


class TelaWebUIRefModLoader(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        names = [refmod.get("name", "") for refmod in _schema_refmods() if refmod.get("name")]
        return io.Schema(
            node_id="TelaWebUIRefModLoader",
            display_name="Tela RefMod 加载",
            category=CATEGORY,
            description="一行一个 RefMod（开关 / 名称 / 强度 / 份数），点“添加”继续加行。"
                        "行顺序就是提示词里的 <Picture N> 序号；没选名称或关掉开关的行会被跳过。",
            inputs=[
                _DynamicGroup.Input(
                    "refmods",
                    template=[
                        io.Combo.Input("refmod", options=[AUTO, *names], default=AUTO,
                                       tooltip="后端 data/refmods 里已有的 RefMod；留“(自动)”表示这一行不用"),
                        io.Float.Input("strength", default=1.0, min=0.0, max=1.0, step=0.05,
                                       tooltip="潜变量强度（0–1），越低越弱"),
                        io.Int.Input("copies", default=1, min=1, max=10, step=1,
                                     tooltip="份数（1–10）：同一个 RefMod 注入几份，不是“对应第几张参考图”"),
                        io.Boolean.Input("enabled", default=True, label_on="启用", label_off="跳过",
                                         tooltip="关掉这一行就跳过它，不改名称也不改强度"),
                    ],
                    min=1, max=20, group_name="RefMod",
                    tooltip="每行一个 RefMod，顺序即传给 tela 的 --refmod 顺序",
                ),
                io.Boolean.Input("toggle_all", default=True, label_on="全部启用", label_off="全部跳过",
                                 tooltip="关闭后所有行都不生效"),
                io.String.Input("server_url", default=DEFAULT_BASE_URL),
            ],
            outputs=[TelaRefMods.Output(display_name="RefMod 列表")],
        )

    @classmethod
    def execute(cls, server_url, toggle_all=True, refmods=None):
        client = TelaClient(server_url)
        paths = {refmod.get("name"): refmod["absPath"] for refmod in client.list_refmods()}
        stack: list[dict[str, Any]] = []
        for row in refmods or []:
            name = row.get("refmod")
            if not toggle_all or not row.get("enabled", True) or not name or name == AUTO:
                continue
            if name not in paths:
                raise ValueError(f"后端没有名为“{name}”的 RefMod，请刷新节点定义")
            stack.append({
                "absPath": paths[name],
                "strength": float(row["strength"] if row.get("strength") is not None else 1.0),
                "copies": int(row["copies"] if row.get("copies") is not None else 1),
            })
        return io.NodeOutput(stack)


class TelaWebUIRefModBuilder(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIRefModBuilder",
            display_name="Tela RefMod 制作",
            category=CATEGORY,
            description="用一批参考图（IMAGE 的 batch）制作可复用的角色/概念潜变量包，存到后端 data/refmods。",
            inputs=[
                io.String.Input("name", default="character", tooltip="只允许字母、数字、下划线、连字符（1–64 位）"),
                io.Image.Input("images", tooltip="batch 里的每张图都会作为一条 --ref"),
                io.String.Input("concept", default=""),
                io.String.Input("description", default="", tooltip="只能用可打印 ASCII（tela 命令行按 ANSI 读参数）"),
                io.Combo.Input("retention", options=[DEFAULT, *tela.RETENTIONS], default=DEFAULT),
                io.String.Input("size", default="", tooltip="可选，WxH 或 Xmp，例如 1mp"),
                io.Combo.Input("dtype", options=[DEFAULT, "f32", "f16", "bf16"], default=DEFAULT),
                io.Boolean.Input("overwrite", default=False, label_on="覆盖同名", label_off="同名报错"),
                io.Mask.Input("mask", optional=True),
                io.String.Input("server_url", default=DEFAULT_BASE_URL),
            ],
            outputs=[
                TelaRefMods.Output(display_name="RefMod 列表"),
                io.String.Output(display_name="RefMod 路径"),
            ],
        )

    @classmethod
    def execute(cls, name, images, concept, description, retention, size, dtype, overwrite, server_url, mask=None):
        client = TelaClient(server_url)
        leftovers: list[str] = []
        try:
            refs = [
                {"absPath": _upload_tensor(client, images[index], media.save_image_tensor, leftovers)}
                for index in range(images.shape[0])
            ]
            mask_path = None
            if mask is not None:
                mask_path = _upload_tensor(client, mask, media.save_mask_tensor, leftovers)
            payload = tela.build_refmod_payload(
                name, refs, concept=concept, description=description,
                retention=retention, size=size, dtype=dtype, mask=mask_path,
            )
            refmod = client.create_refmod(payload, overwrite=overwrite)
        finally:
            _cleanup(leftovers)
        return io.NodeOutput([{"absPath": refmod["absPath"], "strength": 1.0, "copies": 1}], refmod["absPath"])


class TelaWebUIShot(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIShot",
            display_name="Tela 镜头",
            category=CATEGORY,
            description="多镜头分镜：一行一镜（提示词 / 时长 / 是否衔接上一镜），点“添加”继续加镜。"
                        "种子、cfg、负面提示词都是通用参数，沿用 Tela 渲染节点上的设置，不用逐镜填写。",
            inputs=[
                _DynamicGroup.Input(
                    "shots",
                    template=[
                        io.String.Input("prompt", multiline=True, default="",
                                        tooltip="这一镜的画面、动作和声音"),
                        io.Float.Input("seconds", default=5.0, min=0.25, max=30.0, step=0.25,
                                       tooltip="按 24 FPS 换算并对齐到 17k+5 帧"),
                        io.Boolean.Input("chain", default=True, label_on="衔接上一镜", label_off="独立镜头",
                                         tooltip="衔接上一镜时不再重复传图片/视频参考；镜头 1 没有上一镜，衔接会被强制关闭"),
                    ],
                    min=1, max=20, group_name="镜头",
                    tooltip="按行顺序渲染并自动拼接",
                ),
            ],
            outputs=[TelaShots.Output(display_name="镜头列表")],
        )

    @classmethod
    def execute(cls, shots=None):
        result: list[dict[str, Any]] = []
        for index, row in enumerate(shots or []):
            prompt = row.get("prompt") or ""
            if not prompt.strip():
                raise ValueError(f"镜头 {index + 1} 的提示词不能为空")
            result.append(tela.build_shot(
                prompt,
                seconds=row["seconds"] if row.get("seconds") is not None else 5.0,
                chain=index > 0 and bool(row.get("chain")),
            ))
        return io.NodeOutput(result)


class TelaWebUIInpaint(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIInpaint",
            display_name="Tela 局部重绘 / 修脸",
            category=CATEGORY,
            description="底图 + 遮罩（白=重绘 / 黑=保留 / 灰=羽化）。tela 读 RGB 亮度、忽略 alpha。",
            inputs=[
                io.Image.Input("canvas"),
                io.Mask.Input("mask"),
                io.Float.Input("denoise", default=1.0, min=0.0, max=1.0, step=0.01),
                io.Boolean.Input("invert", default=False, label_on="反转遮罩", label_off="保持遮罩"),
                io.Int.Input("grow", default=0, min=0, max=512, step=1),
                io.Int.Input("feather", default=0, min=0, max=512, step=1),
                io.Combo.Input("diff_diffusion", options=tela.DIFFUSION_MODES, default="auto"),
                io.Boolean.Input("facefix", default=False, label_on="开启修脸", label_off="关闭修脸"),
                io.String.Input("server_url", default=DEFAULT_BASE_URL),
            ],
            outputs=[TelaInpaint.Output(display_name="局部重绘")],
        )

    @classmethod
    def execute(cls, canvas, mask, denoise, invert, grow, feather, diff_diffusion, facefix, server_url):
        client = TelaClient(server_url)
        leftovers: list[str] = []
        try:
            canvas_path = _upload_tensor(client, canvas, media.save_image_tensor, leftovers)
            mask_path = _upload_tensor(client, mask, media.save_mask_tensor, leftovers)
        finally:
            _cleanup(leftovers)
        return io.NodeOutput({
            "canvas": canvas_path,
            "mask": {"absPath": mask_path, "invert": bool(invert), "grow": int(grow), "feather": int(feather)},
            "denoise": float(denoise),
            "diffDiffusion": diff_diffusion,
            "facefix": bool(facefix),
        })


class TelaWebUIRender(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIRender",
            display_name="Tela 渲染",
            category=CATEGORY,
            description="提交渲染到 Tela WebUI 后端（/api/jobs），订阅 SSE 进度并取回成片。任务在后端串行执行。",
            inputs=[
                io.Combo.Input("mode", options=tela.MODES, default="Ref2VA"),
                io.String.Input("prompt", multiline=True, default=""),
                io.String.Input("negative_prompt", multiline=True, default=""),
                io.Int.Input("width", default=1280, min=32, max=8192, step=32,
                             tooltip="右键“转换为输入”后可接分辨率选择器；会就近吸附到 32 的倍数"),
                io.Int.Input("height", default=704, min=32, max=8192, step=32,
                             tooltip="右键“转换为输入”后可接分辨率选择器；会就近吸附到 32 的倍数"),
                io.Float.Input("seconds", default=5.0, min=0.25, max=30.0, step=0.25,
                               tooltip="单镜头时长：按 24 FPS 换算并对齐到 17k+5 帧；H3-Image 固定 1 帧。"
                                       "接了 Tela 镜头（多镜头）时这一项不决定成片长度，每镜时长在镜头节点里填"),
                io.Combo.Input("sampler", options=[DEFAULT, *tela.SAMPLERS], default=DEFAULT),
                io.Int.Input("steps", default=8, min=0, max=200, step=1, tooltip="0 表示不传，由引擎默认"),
                io.Float.Input("cfg", default=1.0, min=0.0, max=30.0, step=0.1, tooltip="0 表示不传，由引擎默认"),
                io.Int.Input("seed", default=-1, min=-1, max=tela.MAX_SEED, step=1, control_after_generate=True,
                             tooltip="-1 为随机"),
                io.Int.Input("crf", default=18, min=0, max=51, step=1),
                io.Combo.Input("pix_fmt", options=[DEFAULT, *tela.PIX_FMTS], default=DEFAULT),
                io.Combo.Input("audio_mode", options=tela.AUDIO_MODES, default="generate",
                               tooltip="path 需要在下方填音频绝对路径"),
                io.String.Input("audio_path", default=""),
                io.Autogrow.Input("ref_images", optional=True,
                                  tooltip="参考图（Ref2VA）；每连一个槽位会自动多出下一个，batch 里每张图都是一条参考",
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Image.Input("ref_image"),
                                      prefix="ref_image_", min=0, max=MAX_REF_IMAGES)),
                io.Autogrow.Input("ref_videos", optional=True,
                                  tooltip="参考视频（Ref2VA）",
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Video.Input("ref_video"),
                                      prefix="ref_video_", min=0, max=MAX_REF_VIDEOS)),
                io.Autogrow.Input("ref_audios", optional=True,
                                  tooltip="参考音频；T2VA 也能用（只有音频参考时不算视觉参考）",
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Audio.Input("ref_audio"),
                                      prefix="ref_audio_", min=0, max=MAX_REF_AUDIOS)),
                io.String.Input("ref_media_path", multiline=True, default="",
                                tooltip="已有的视频/音频绝对路径，一行一个；会先上传给后端"),
                io.Image.Input("first_frame", optional=True, tooltip="仅 FL2VA"),
                io.Image.Input("last_frame", optional=True, tooltip="仅 FL2VA"),
                TelaModel.Input("model", optional=True),
                TelaLoras.Input("loras", optional=True),
                TelaRefMods.Input("refmods", optional=True),
                TelaShots.Input("shots", optional=True),
                TelaInpaint.Input("inpaint", optional=True),
                io.String.Input("server_url", default=DEFAULT_BASE_URL),
            ],
            outputs=[
                io.Image.Output(display_name="图像"),
                io.Video.Output(display_name="视频"),
                io.String.Output(display_name="成片路径"),
                io.String.Output(display_name="任务信息"),
            ],
        )

    @classmethod
    def execute(cls, mode, prompt, negative_prompt, width, height, seconds,
                sampler, steps, cfg, seed, crf, pix_fmt, audio_mode, audio_path, ref_media_path,
                server_url, ref_images=None, ref_videos=None, ref_audios=None, first_frame=None,
                last_frame=None, model=None, loras=None, refmods=None, shots=None, inpaint=None):
        client = TelaClient(server_url)
        leftovers: list[str] = []
        try:
            refs: list[dict] = []
            for tensor in _slot_values(ref_images):
                for image in _image_batch(tensor):
                    refs.append({"absPath": _upload_tensor(client, image, media.save_image_tensor, leftovers)})
            for video in _slot_values(ref_videos):
                video_path = media.temp_path(".mp4")
                media.save_video(video, video_path)
                refs.append({"absPath": _upload(client, video_path, leftovers)})
            for audio in _slot_values(ref_audios):
                audio_path = media.temp_path(".wav")
                media.save_audio(audio, audio_path)
                refs.append({"absPath": _upload(client, audio_path, leftovers)})
            for line in ref_media_path.splitlines():
                if line.strip():
                    refs.append({"absPath": _upload_path(client, line, leftovers)})
            first_path = _upload_tensor(client, first_frame, media.save_image_tensor, leftovers) if first_frame is not None else None
            last_path = _upload_tensor(client, last_frame, media.save_image_tensor, leftovers) if last_frame is not None else None

            payload = tela.build_render_request({
                "mode": mode, "prompt": prompt, "negativePrompt": negative_prompt,
                "width": width, "height": height,
                "seconds": seconds, "sampler": sampler, "steps": steps, "cfg": cfg, "seed": seed,
                "crf": crf, "pixFmt": pix_fmt, "audioMode": audio_mode, "audioPath": audio_path,
                "refs": refs, "firstFrame": first_path, "lastFrame": last_path,
                "model": model, "loras": loras, "refmods": refmods, "shots": shots, "inpaint": inpaint,
            })
            job = client.submit_job(payload)
        finally:
            _cleanup(leftovers)

        job_id = job["id"]
        progress = comfy.utils.ProgressBar(100)
        preview = None
        final: tuple[str, dict] | None = None
        try:
            for event, data in client.stream_job(job_id):
                if event == "__idle__":
                    throw_exception_if_processing_interrupted()
                elif event == "progress":
                    progress.update_absolute(int(data.get("progress", 0)), 100, preview)
                elif event == "preview":
                    preview = _preview_tuple(data.get("dataUrl"))
                elif event in ("done", "error"):
                    final = (event, data)
                    break
        except BaseException:
            client.cancel_job(job_id)
            raise

        if final is None:
            raise TelaApiError("任务流结束但没有收到结果")
        event, data = final
        record = data.get("job") or {}
        if event == "error" or record.get("status") != "completed":
            raise RuntimeError(f"渲染失败：{data.get('message') or record.get('error') or record.get('status')}")

        output_path = _resolve_output(client, record)
        if mode == "H3-Image":
            image, video = media.load_image(output_path), None
        else:
            image, video = media.first_video_frame(output_path), InputImpl.VideoFromFile(output_path)
        info = (
            f"job={job_id} · {payload['width']}x{payload['height']} · {payload['frames']} 帧 · "
            f"seed={payload['seed']} · {output_path}"
        )
        return io.NodeOutput(image, video, output_path, info)


class TelaWebUIFreeVram(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIFreeVram",
            display_name="Tela 释放显存",
            category=CATEGORY,
            description="调用后端 /api/vram/free。只有 tela serve 常驻时才会真正释放；每次 render 的子进程结束后显存自然归还。",
            inputs=[io.String.Input("server_url", default=DEFAULT_BASE_URL)],
            outputs=[io.String.Output(display_name="结果")],
        )

    @classmethod
    def execute(cls, server_url):
        result = TelaClient(server_url).free_vram()
        return io.NodeOutput(result.get("message", "已释放"))


class TelaWebUIExtension(ComfyExtension):
    async def get_node_list(self):
        return [
            TelaWebUIModels, TelaWebUILoraStack, TelaWebUIRefModLoader, TelaWebUIRefModBuilder,
            TelaWebUIShot, TelaWebUIInpaint, TelaWebUIRender, TelaWebUIFreeVram,
        ]


async def comfy_entrypoint():
    return TelaWebUIExtension()
