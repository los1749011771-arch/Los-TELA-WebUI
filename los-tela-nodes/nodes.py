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
UNSELECTED = tela.UNSELECTED
SCHEMA_TTL = 10.0

MAX_REF_IMAGES = 10
MAX_REF_VIDEOS = 6
MAX_REF_AUDIOS = 6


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


def _default_asset_label(models: dict | None, category: str, group: str, field: str) -> str:
    abs_path = ((models or {}).get("defaults") or {}).get(group, {}).get(field)
    if abs_path:
        for label, path in _asset_labels(models or {}, category).items():
            if path == abs_path:
                return label
    return AUTO


def _resolve_asset(models: dict, category: str, label: str) -> str | None:
    if not label or label == AUTO:
        return None
    labels = _asset_labels(models, category)
    if label not in labels:
        raise ValueError(f"后端模型列表里没有“{label}”，请刷新节点定义或检查后端模型目录")
    return labels[label]


# ---------------------------------------------------------------- 媒体上传

def _upload_media(client, value, saver, leftovers, extension=".png"):
    path = media.temp_path(extension)
    leftovers.append(path)
    saver(value, path)
    return client.upload(path)["absPath"]


def _upload_path(client: TelaClient, path: str) -> str:
    path = path.strip().strip('"')
    if not os.path.isabs(path):
        raise ValueError(f"参考素材必须是绝对路径：{path}")
    if not os.path.isfile(path):
        raise ValueError(f"参考素材不存在：{path}")
    return client.upload(path)["absPath"]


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
                io.Combo.Input("checkpoint", display_name="底模", options=_asset_options(models, "checkpoints"), default=_default_asset_label(models, "checkpoints", "video", "checkpoint")),
                io.Combo.Input("text_encoder", display_name="文本编码器", options=_asset_options(models, "textEncoders"), default=_default_asset_label(models, "textEncoders", "video", "textEncoder")),
                io.Combo.Input("video_vae", display_name="视频 VAE", advanced=True, options=_asset_options(models, "videoVaes"), default=_default_asset_label(models, "videoVaes", "video", "videoVae")),
                io.Combo.Input("audio_vae", display_name="音频 VAE", advanced=True, options=_asset_options(models, "audioVaes"), default=_default_asset_label(models, "audioVaes", "video", "audioVae")),
                io.Combo.Input("image_vae", display_name="图像 VAE", advanced=True, options=[AUTO, NONE, *_asset_options(models, "imageVaes")[1:]], default=_default_asset_label(models, "imageVaes", "image", "imageVae")),
                io.Combo.Input("quant", display_name="底模量化", options=tela.QUANTS, default="int8",
                              tooltip="RTX 50 / sm_120 禁止 w4a4 与 vae-video-dec=int4，已在选项里剔除"),
                io.Combo.Input("spark", display_name="Spark 加速", advanced=True, options=list(tela.SWITCH_LABELS), default="开启"),
                io.Combo.Input("step_cache", display_name="步间缓存", options=[DEFAULT, *tela.STEP_CACHES], default="tea"),
                io.Combo.Input("vram_budget", display_name="显存预算", options=[DEFAULT, *tela.VRAM_BUDGETS], default="16gb"),
                io.DynamicCombo.Input(
                    "window_preset", display_name="分窗预设",
                    tooltip="自动使用引擎默认值；均衡和平滑会按帧数切窗；"
                            "自定义时可设置窗口帧数和重叠",
                    options=[
                        io.DynamicCombo.Option(tela.enum_label(preset, tela.WINDOW_LABELS), [
                            io.Int.Input("window_frames", display_name="窗口帧数", default=124, min=0, max=4096, step=1,
                                         tooltip="每个窗口的帧数，0 表示交给引擎"),
                            io.Int.Input("window_overlap", display_name="重叠帧数", default=17, min=0, max=512, step=1,
                                         tooltip="相邻窗口的重叠帧数"),
                        ] if preset == "custom" else [])
                        for preset in tela.WINDOW_PRESETS
                    ],
                ),
                io.Combo.Input("vae_video_dec_quant", display_name="视频VAE解码量化", advanced=True, options=["auto", "int8", "int8:bf16"], default="int8",
                               tooltip="降低视频VAE解码显存占用；RTX 50 / sm_120 禁用 int4"),
                io.Combo.Input("upscaler", display_name="原生超分", advanced=True, options=tela.UPSCALERS, default="关闭",
                               tooltip="v0.5.19 原生 RelayVSR/SeedVR2 超分；开启后出片完自动硬卸载显存并执行超分"),
            ],
            outputs=[TelaModel.Output(display_name="模型")],
        )

    @classmethod
    def execute(cls, checkpoint, text_encoder, video_vae, audio_vae, image_vae,
                quant, spark, step_cache, vram_budget, window_preset, vae_video_dec_quant="auto", upscaler="关闭"):
        model = {"checkpointLabel": checkpoint, "textEncoderLabel": text_encoder,
                 "videoVaeLabel": video_vae, "audioVaeLabel": audio_vae, "imageVaeLabel": image_vae}
        if upscaler and upscaler != "关闭":
            model["upscaler"] = upscaler
        if vae_video_dec_quant != "auto":
            model["vaeVideoDecQuant"] = vae_video_dec_quant
        if quant != "auto":
            model["quant"] = quant
        spark = tela.enum_value(spark, tela.SWITCH_LABELS)
        if spark is not None:
            model["spark"] = spark
        if step_cache != DEFAULT:
            model["stepCache"] = step_cache
        if vram_budget != DEFAULT:
            model["vramBudget"] = vram_budget
        # DynamicCombo 传入的是字典：选中项在 window_preset 键下，选中项自带的控件按自己的 id 平铺。
        preset = tela.enum_value(window_preset["window_preset"], tela.WINDOW_LABELS)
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
                    "loras", display_name="LoRA 列表",
                    template=[
                        io.Combo.Input("lora", display_name="LoRA 文件", options=[UNSELECTED, *_asset_labels(models or {}, "loras")], default=UNSELECTED,
                                       tooltip="后端模型目录里白名单内的 H3 LoRA；留“(未选择)”表示这一行不挂 LoRA"),
                        io.Float.Input("strength", display_name="强度", default=1.0, min=-2.0, max=2.0, step=0.05,
                                       tooltip="LoRA 强度，0 等于不生效"),
                        io.Combo.Input("mode", display_name="模式", options=[DEFAULT, *tela.LORA_MODES], default="fold",
                                       tooltip="fold / branch / ref，留“(默认)”由引擎决定"),
                        io.Boolean.Input("enabled", display_name="启用该行", default=True, label_on="启用", label_off="跳过",
                                         tooltip="关掉这一行就跳过它，不改文件也不改强度"),
                    ],
                    min=1, max=20, group_name="LoRA",
                    tooltip="每行一个 LoRA，顺序即传给 tela 的 --lora 顺序",
                ),
                io.Boolean.Input("toggle_all", display_name="启用全部", default=True, label_on="全部启用", label_off="全部跳过",
                                 tooltip="关闭后所有行都不生效"),
            ],
            outputs=[TelaLoras.Output(display_name="LoRA 列表")],
        )

    @classmethod
    def execute(cls, toggle_all=True, loras=None):
        stack: list[dict[str, Any]] = []
        for row in loras or []:
            label = row.get("lora")
            if not toggle_all or not row.get("enabled", True) or label in (None, "", AUTO, UNSELECTED):
                continue
            entry: dict[str, Any] = {
                "label": label,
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
                    "refmods", display_name="RefMod 列表",
                    template=[
                        io.Combo.Input("refmod", display_name="RefMod 名称", options=[UNSELECTED, *names], default=UNSELECTED,
                                       tooltip="后端 data/refmods 里已有的 RefMod；留“(未选择)”表示这一行不用"),
                        io.Float.Input("strength", display_name="强度", default=1.0, min=0.0, max=1.0, step=0.05,
                                       tooltip="潜变量强度（0–1），越低越弱"),
                        io.Int.Input("copies", display_name="份数", default=1, min=1, max=10, step=1,
                                     tooltip="份数（1–10）：同一个 RefMod 注入几份，不是“对应第几张参考图”"),
                        io.Boolean.Input("enabled", display_name="启用该行", default=True, label_on="启用", label_off="跳过",
                                         tooltip="关掉这一行就跳过它，不改名称也不改强度"),
                    ],
                    min=1, max=20, group_name="RefMod",
                    tooltip="每行一个 RefMod，顺序即传给 tela 的 --refmod 顺序",
                ),
                io.Boolean.Input("toggle_all", display_name="启用全部", default=True, label_on="全部启用", label_off="全部跳过",
                                 tooltip="关闭后所有行都不生效"),
            ],
            outputs=[TelaRefMods.Output(display_name="RefMod 列表")],
        )

    @classmethod
    def execute(cls, toggle_all=True, refmods=None):
        stack: list[dict[str, Any]] = []
        for row in refmods or []:
            name = row.get("refmod")
            if not toggle_all or not row.get("enabled", True) or name in (None, "", AUTO, UNSELECTED):
                continue
            stack.append({
                "name": name,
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
                io.String.Input("name", display_name="名称", default="character", tooltip="只允许字母、数字、下划线、连字符（1–64 位）"),
                io.Image.Input("images", display_name="参考图像", tooltip="batch 里的每张图都会作为一条 --ref"),
                io.String.Input("concept", display_name="概念(仅英文ASCII)", default=""),
                io.String.Input("description", display_name="描述(仅英文ASCII)", default="", tooltip="只能用可打印 ASCII（tela 命令行按 ANSI 读参数）"),
                io.Combo.Input("retention", display_name="保留方式", options=["默认", *tela.RETENTION_LABELS], default="默认"),
                io.String.Input("size", display_name="尺寸", default="", tooltip="可选，WxH 或 Xmp，例如 1mp"),
                io.Combo.Input("dtype", display_name="数据类型", options=[DEFAULT, "f32", "f16", "bf16"], default=DEFAULT),
                io.Boolean.Input("overwrite", display_name="覆盖同名文件", default=False, label_on="覆盖同名", label_off="同名报错"),
                io.Mask.Input("mask", display_name="遮罩(图像)", optional=True),
                io.String.Input("server_url", display_name="后端地址", advanced=True, default=DEFAULT_BASE_URL),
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
                {"absPath": _upload_media(client, images[index], media.save_image_tensor, leftovers)}
                for index in range(images.shape[0])
            ]
            mask_path = None
            if mask is not None:
                mask_path = _upload_media(client, mask, media.save_mask_tensor, leftovers)
            payload = tela.build_refmod_payload(
                name, refs, concept=concept, description=description,
                retention=retention, size=size, dtype=dtype, mask=mask_path,
            )
            refmod = client.create_refmod(payload, overwrite=overwrite)
        finally:
            _cleanup(leftovers)
        return io.NodeOutput([{"absPath": refmod["absPath"], "strength": 1.0, "copies": 1}], refmod["absPath"])


class TelaWebUIPeRefs(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIPeRefs",
            display_name="Tela PE 参考块",
            category=CATEGORY,
            description="按实际启用的参考图/视频/音频或首尾帧自动生成 Gemma4 PE 参考占位符与编号说明，直接连进 PE template 的 values.e。",
            inputs=[
                io.Combo.Input("task", display_name="任务类型", options=["REF2AV", "FL2AV", "I2AV", "T2AV"], default="REF2AV"),
                io.Float.Input("seconds", display_name="时长(秒)", default=5.0, min=0.25, max=30.0, step=0.25,
                               tooltip="仅 FL2AV/L2AV 用于标注尾帧时间点（exact final frame at Xs）"),
                io.Autogrow.Input("ref_images", display_name="参考图像", optional=True,
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Image.Input("ref_image", display_name="参考图像"),
                                      prefix="ref_image_", min=0, max=MAX_REF_IMAGES)),
                io.Autogrow.Input("ref_videos", display_name="参考视频", optional=True,
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.AnyType.Input("ref_video", display_name="参考视频"),
                                      prefix="ref_video_", min=0, max=MAX_REF_VIDEOS)),
                io.Autogrow.Input("ref_audios", display_name="参考音频", optional=True,
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.AnyType.Input("ref_audio", display_name="参考音频"),
                                      prefix="ref_audio_", min=0, max=MAX_REF_AUDIOS)),
                io.Image.Input("first_frame", display_name="首帧", optional=True, tooltip="仅 FL2AV / I2AV"),
                io.Image.Input("last_frame", display_name="尾帧", optional=True, tooltip="仅 FL2AV"),
            ],
            outputs=[io.String.Output(display_name="参考块文本")],
        )

    @classmethod
    def execute(cls, task="REF2AV", seconds=5.0, ref_images=None, ref_videos=None, ref_audios=None,
                first_frame=None, last_frame=None):
        image_count = sum(len(_image_batch(tensor)) for tensor in _slot_values(ref_images))
        video_count = len(_slot_values(ref_videos))
        audio_count = len(_slot_values(ref_audios))
        has_first = first_frame is not None if (first_frame is not None or last_frame is not None) else None
        has_last = last_frame is not None if (first_frame is not None or last_frame is not None) else None
        return io.NodeOutput(tela.build_pe_references_block(
            image_count, video_count, audio_count, task=task,
            has_first=has_first, has_last=has_last, seconds=seconds,
        ))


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
                    display_name="分镜",
                    template=[
                        io.String.Input("prompt", display_name="提示词", multiline=True, default="",
                                        tooltip="这一镜的画面、动作和声音"),
                        io.Float.Input("seconds", display_name="时长(秒)", default=5.0, min=0.25, max=30.0, step=0.25,
                                       tooltip="按 24 FPS 换算并对齐到 17k+5 帧"),
                        io.Boolean.Input("chain", display_name="衔接上一镜", default=True, label_on="衔接上一镜", label_off="独立镜头",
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
                io.Image.Input("canvas", display_name="底图(图像)", optional=True),
                io.Video.Input("canvas_video", display_name="底图(视频)", optional=True),
                io.Mask.Input("mask", display_name="遮罩(图像)", optional=True),
                io.Video.Input("mask_video", display_name="遮罩(视频)", optional=True),
                io.Float.Input("denoise", display_name="重绘强度", default=1.0, min=0.0, max=1.0, step=0.01),
                io.Boolean.Input("invert", display_name="反转遮罩", default=False, label_on="反转遮罩", label_off="保持遮罩"),
                io.Int.Input("grow", display_name="遮罩扩张", default=0, min=0, max=512, step=1),
                io.Int.Input("feather", display_name="遮罩羽化", default=0, min=0, max=512, step=1),
                io.Combo.Input("diff_diffusion", display_name="差异扩散", options=list(tela.SWITCH_LABELS), default="自动"),
                io.Boolean.Input("facefix", display_name="修脸", default=False, label_on="开启修脸", label_off="关闭修脸"),
            ],
            outputs=[TelaInpaint.Output(display_name="局部重绘")],
        )

    @classmethod
    def execute(cls, denoise, invert, grow, feather, diff_diffusion, facefix,
                canvas=None, canvas_video=None, mask=None, mask_video=None):
        if (canvas is None) == (canvas_video is None):
            raise ValueError("请选择一个图像或视频作为底图")
        if mask is not None and mask_video is not None:
            raise ValueError("图像遮罩和视频遮罩只能选择一个")
        if facefix and mask is None and mask_video is None:
            raise ValueError("修脸需要遮罩")
        return io.NodeOutput({
            "canvas": canvas, "canvas_video": canvas_video, "mask": mask, "mask_video": mask_video,
            "invert": invert, "grow": grow, "feather": feather, "denoise": denoise,
            "diffDiffusion": diff_diffusion, "facefix": facefix,
        })


def _upload_inpaint(client, raw, leftovers):
    result = {key: raw[key] for key in ("denoise", "diffDiffusion", "facefix")}
    for field, saver, extension in (
        ("canvas", media.save_image_tensor, ".png"), ("canvas_video", media.save_video, ".mp4"),
        ("mask", media.save_mask_tensor, ".png"), ("mask_video", media.save_video, ".mp4"),
    ):
        if raw.get(field) is None:
            continue
        path = _upload_media(client, raw[field], saver, leftovers, extension)
        if field.startswith("canvas"):
            result["canvas"] = path
        else:
            result["mask"] = {"absPath": path, **{key: raw[key] for key in ("invert", "grow", "feather")}}
    return result


def _resolve_models(client, model, loras):
    model = dict(model or {})
    loras = [dict(row) for row in loras or []]
    catalog = None

    def resolve(category, label):
        nonlocal catalog
        if catalog is None:
            catalog = client.models()
        return _resolve_asset(catalog, category, label)

    for key, category in (("checkpoint", "checkpoints"), ("textEncoder", "textEncoders"),
                          ("videoVae", "videoVaes"), ("audioVae", "audioVaes"), ("imageVae", "imageVaes")):
        label = model.pop(key + "Label", None)
        if key == "imageVae" and label == NONE:
            model[key] = "off"
        elif label and label != AUTO:
            model[key] = resolve(category, label)
    for row in loras:
        if "label" in row:
            row["absPath"] = resolve("loras", row.pop("label"))
    return model, loras


def _resolve_refmods(client, rows):
    result = [dict(row) for row in rows or []]
    pending = [row for row in result if row.get("name") and not row.get("absPath")]
    if pending:
        paths = {item["name"]: item["absPath"] for item in client.list_refmods()}
        for row in pending:
            name = row.pop("name")
            if name not in paths:
                raise ValueError(f"后端没有名为“{name}”的 RefMod，请刷新节点定义")
            row["absPath"] = paths[name]
    return result


class TelaWebUIRender(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIRender",
            display_name="Tela 渲染",
            category=CATEGORY,
            description="提交渲染到 Tela WebUI 后端（/api/jobs），订阅 SSE 进度并取回成片。任务在后端串行执行。",
            inputs=[
                io.Combo.Input("mode", display_name="模式", options=tela.MODES, default="Ref2VA"),
                io.String.Input("prompt", display_name="提示词", multiline=True, default=""),
                io.String.Input("negative_prompt", display_name="负面提示词", multiline=True, default=""),
                io.Int.Input("width", display_name="宽度", default=1280, min=32, max=8192, step=32,
                             tooltip="右键“转换为输入”后可接分辨率选择器；会就近吸附到 32 的倍数"),
                io.Int.Input("height", display_name="高度", default=704, min=32, max=8192, step=32,
                             tooltip="右键“转换为输入”后可接分辨率选择器；会就近吸附到 32 的倍数"),
                io.Float.Input("seconds", display_name="时长(秒)", default=5.0, min=0.25, max=30.0, step=0.25,
                               tooltip="单镜头时长：按 24 FPS 换算并对齐到 17k+5 帧；H3-Image 固定 1 帧。"
                                       "接了 Tela 镜头（多镜头）时这一项不决定成片长度，每镜时长在镜头节点里填"),
                io.Combo.Input("sampler", display_name="采样器", advanced=True, options=[DEFAULT, *tela.SAMPLERS], default="lcm"),
                io.Int.Input("steps", display_name="采样步数", default=8, min=0, max=200, step=1, tooltip="0 表示不传，由引擎默认"),
                io.Float.Input("cfg", display_name="引导强度", default=1.0, min=0.0, max=30.0, step=0.1, tooltip="0 表示不传，由引擎默认"),
                io.Int.Input("seed", display_name="随机种子", default=-1, min=-1, max=tela.MAX_SEED, step=1, control_after_generate=True,
                             tooltip="-1 为随机"),
                io.Int.Input("crf", display_name="视频质量 (CRF)", advanced=True, default=18, min=0, max=51, step=1),
                io.Combo.Input("pix_fmt", display_name="像素格式", advanced=True, options=[DEFAULT, *tela.PIX_FMTS], default="yuv420p"),
                io.DynamicCombo.Input("audio_mode", display_name="音频模式", options=[
                    io.DynamicCombo.Option(label, [io.String.Input("audio_path", display_name="音频路径", default="")] if mode == "path" else [])
                    for label, mode in tela.AUDIO_LABELS.items()
                ]),
                io.Autogrow.Input("ref_images", display_name="参考图像", optional=True,
                                  tooltip="参考图（Ref2VA）；每连一个槽位会自动多出下一个，batch 里每张图都是一条参考",
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Image.Input("ref_image", display_name="参考图像"),
                                      prefix="ref_image_", min=0, max=MAX_REF_IMAGES)),
                io.Autogrow.Input("ref_videos", display_name="参考视频", optional=True,
                                  tooltip="参考视频（Ref2VA）",
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Video.Input("ref_video", display_name="参考视频"),
                                      prefix="ref_video_", min=0, max=MAX_REF_VIDEOS)),
                io.Autogrow.Input("ref_audios", display_name="参考音频", optional=True,
                                  tooltip="参考音频；T2VA 也能用（只有音频参考时不算视觉参考）",
                                  template=io.Autogrow.TemplatePrefix(
                                      input=io.Audio.Input("ref_audio", display_name="参考音频"),
                                      prefix="ref_audio_", min=0, max=MAX_REF_AUDIOS)),
                io.String.Input("ref_media_path", display_name="参考素材路径", advanced=True, multiline=True, default="",
                                tooltip="已有的视频/音频绝对路径，一行一个；会先上传给后端"),
                io.Image.Input("first_frame", display_name="首帧", optional=True, tooltip="仅 FL2VA"),
                io.Image.Input("last_frame", display_name="尾帧", optional=True, tooltip="仅 FL2VA"),
                TelaModel.Input("model", display_name="模型", optional=True),
                TelaLoras.Input("loras", display_name="LoRA 列表", optional=True),
                TelaRefMods.Input("refmods", display_name="RefMod 列表", optional=True),
                TelaShots.Input("shots", display_name="分镜", optional=True),
                TelaInpaint.Input("inpaint", display_name="局部重绘", optional=True),
                io.String.Input("server_url", display_name="后端地址", advanced=True, default=DEFAULT_BASE_URL),
            ],
            outputs=[
                io.Image.Output(display_name="图像"),
                io.Video.Output(display_name="视频"),
                io.String.Output(display_name="成片路径"),
                io.String.Output(display_name="任务信息"),
                io.Audio.Output(display_name="音频"),
            ],
        )

    @classmethod
    def execute(cls, mode, prompt, negative_prompt, width, height, seconds,
                sampler, steps, cfg, seed, crf, pix_fmt, audio_mode, ref_media_path,
                server_url, ref_images=None, ref_videos=None, ref_audios=None, first_frame=None,
                last_frame=None, model=None, loras=None, refmods=None, shots=None, inpaint=None, audio_path=""):
        client = TelaClient(server_url)
        leftovers: list[str] = []
        try:
            refs: list[dict] = []
            for tensor in _slot_values(ref_images):
                for image in _image_batch(tensor):
                    refs.append({"absPath": _upload_media(client, image, media.save_image_tensor, leftovers)})
            for video in _slot_values(ref_videos):
                refs.append({"absPath": _upload_media(client, video, media.save_video, leftovers, ".mp4")})
            for audio in _slot_values(ref_audios):
                tmp_audio_path = _upload_media(client, audio, media.save_audio, leftovers, ".wav")
                refs.append({"absPath": tmp_audio_path})
            for line in ref_media_path.splitlines():
                if line.strip():
                    refs.append({"absPath": _upload_path(client, line)})
            first_path = _upload_media(client, first_frame, media.save_image_tensor, leftovers) if first_frame is not None else None
            last_path = _upload_media(client, last_frame, media.save_image_tensor, leftovers) if last_frame is not None else None

            audio_mode, audio_path = tela.audio_selection(audio_mode, audio_path)
            if audio_mode == "path":
                if tela.media_kind(audio_path.strip('"')) != "audio":
                    raise ValueError(f"请指定有效的音频文件路径：{audio_path}")
                audio_path = _upload_path(client, audio_path)
            model, loras = _resolve_models(client, model, loras)
            refmods = _resolve_refmods(client, refmods)
            if inpaint:
                inpaint = _upload_inpaint(client, inpaint, leftovers)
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
            for event, data in client.stream_job(job_id, idle_timeout=0.25):
                throw_exception_if_processing_interrupted()
                if event == "progress":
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
            image, video, audio = media.load_image(output_path), None, None
        else:
            image, video = media.first_video_frame(output_path), InputImpl.VideoFromFile(output_path)
            audio = media.extract_video_audio(output_path)
        duration = f"{payload['frames']} 帧"
        if shots:
            total = sum(shot.get("frames", payload["frames"]) for shot in shots)
            duration = f"共 {len(shots)} 镜 · 共 {total} 帧"
        info = (
            f"job={job_id} · {payload['width']}x{payload['height']} · {duration} · "
            f"seed={payload['seed']} · {output_path}"
        )
        return io.NodeOutput(image, video, output_path, info, audio)


class TelaWebUIFreeVram(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="TelaWebUIFreeVram",
            display_name="Tela 释放显存",
            category=CATEGORY,
            is_output_node=True,
            description="后端默认使用常驻 tela serve。可串联在任意节点之间（经过即释放常驻显存并原样透传），也可不连线单独运行。",
            inputs=[
                io.AnyType.Input("anything", display_name="任意输入", optional=True,
                                 tooltip="可接入任意上游输出（如视频/图像/路径），经过此节点时先释放显存再原样透传"),
                io.String.Input("server_url", display_name="后端地址", advanced=True, default=DEFAULT_BASE_URL),
            ],
            outputs=[
                io.AnyType.Output(display_name="透传输出"),
                io.String.Output(display_name="结果"),
            ],
        )

    @classmethod
    def fingerprint_inputs(cls, **kwargs):
        return float("nan")

    @classmethod
    def execute(cls, server_url, anything=None):
        result = TelaClient(server_url).free_vram()
        return io.NodeOutput(anything, result.get("message", "已释放"))


class TelaWebUIExtension(ComfyExtension):
    async def get_node_list(self):
        return [
            TelaWebUIModels, TelaWebUILoraStack, TelaWebUIRefModLoader, TelaWebUIRefModBuilder,
            TelaWebUIPeRefs, TelaWebUIShot, TelaWebUIInpaint, TelaWebUIRender, TelaWebUIFreeVram,
        ]


async def comfy_entrypoint():
    return TelaWebUIExtension()
