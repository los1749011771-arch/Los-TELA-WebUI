# los-tela-nodes 交接文档

> 更新时间：2026-12-08
> 交接对象：接手本节点包继续开发的模型/人
> 仓库：`D:\project\tela-webui`（分支 `master`）
> 节点包位置：`los-tela-nodes/`（**整个目录尚未提交到 git，是 untracked 状态**）

---

## 0. 先读这一段（TL;DR）

1. 这是「路线 B」的 ComfyUI 节点包：节点只负责 **表单 → JSON → 提交给 Tela WebUI 后端**，真正的渲染、校验、模型桥接、分镜拼接、进度解析、成片落盘全部在 `server/`（Fastify 后端，默认 `http://127.0.0.1:3001`）里做。节点包**从不直接调用 `tela.exe`**。
   三层关系：

   ```text
   ComfyUI 节点 (Python, los-tela-nodes/)
        │  HTTP: /api/uploads, /api/jobs, SSE /api/jobs/:id/stream
        ▼
   Tela WebUI 后端 (server/, Fastify, 127.0.0.1:3001)
        │  spawn: tela render ...（当前，每个任务新进程）
        ▼
   bin/tela/tela.exe (v0.5.8, MiniMax-H3 推理引擎)
   ```

2. 节点包功能上已完整可用：8 个节点、多镜头分镜、LoRA 堆叠、RefMod 加载/制作、局部重绘、参考图/视频/音频上传、SSE 进度与预览、成片回传。纯标准库测试 42 个全部通过。
3. **最后一次需求是「消除每次任务都新起 `tela render` 进程的冷启动」→ 用户已批准实现「常驻 `tela serve` 模式」，但只完成了调研和实测探测，没有写一行实现代码**（转去写本文档）。调研结论和实测数据见第 6 节，照着做即可。
4. 节点包当前所有改动都没有 commit，`.gitignore` 加了 `__pycache__/` 和 `*.pyc` 也未提交。**接手第一件事建议先提交一次**，避免丢失。

---

## 1. 安装与运行

- 节点包通过 **目录联接（junction）** 安装到 ComfyUI：
  - 当前已装好：`E:\ComfyUI-aki-v3\ComfyUI\custom_nodes\los-tela-nodes -> D:\project\tela-webui\los-tela-nodes`
  - 安装/卸载脚本：`scripts/install-comfyui-nodes.ps1`（`-Remove` 卸载，`-ComfyUIRoot` 指定别的 ComfyUI）
- ComfyUI 根目录：`E:\ComfyUI-aki-v3\ComfyUI`，其 Python 解释器：`E:/ComfyUI-aki-v3/python/python.exe`
- 后端启动：仓库根 `npm run dev:server`（或 `npm --prefix server run dev`），端口 `PORT` 环境变量，默认 **3001**
- 节点里的 `server_url` 默认值来自 `tela_client.DEFAULT_BASE_URL`：先读环境变量 `TELA_WEBUI_URL`，否则 `http://127.0.0.1:3001`（在模块 import 时求值，改环境变量要重启 ComfyUI）
- 改节点 Python 代码后必须**重启 ComfyUI**；只改 `web/rows-canvas.js` 可以浏览器强刷

---

## 2. 文件职责

| 文件 | 职责 |
| --- | --- |
| `__init__.py` | 导出 `TelaWebUIExtension`、`comfy_entrypoint`；声明 `WEB_DIRECTORY = "./web"` 让 ComfyUI 加载经典画布扩展 |
| `nodes.py` | 全部 8 个节点的 schema 与执行逻辑（本文档第 3 节） |
| `request.py` | **纯标准库**的请求组装与校验，镜像后端 `server/src/tela-args.ts` 与 `web/src/lib/math.ts` 的规则。不依赖 ComfyUI，可单独测试 |
| `tela_client.py` | 纯标准库 HTTP 客户端：上传（multipart）、提交任务、SSE 订阅、取消、下载、RefMod、释放显存；带 10s TTL 的 `cached()` 给下拉列表用 |
| `media.py` | ComfyUI 张量 ↔ 磁盘文件：IMAGE→PNG、MASK→灰度 PNG、AUDIO→WAV、VIDEO→mp4、PNG→IMAGE、取视频首帧（PyAV） |
| `web/rows-canvas.js` | 经典画布补丁：让 `_DynamicGroup`（多行控件）在旧画布上可编辑，并加「＋添加一行 / －删除最后一行」按钮 |
| `tests/test_tela_nodes.py` | 42 个纯标准库单元测试（数学对齐、请求组装、校验、HTTP 客户端 + 本地假服务器） |
| `HANDOFF.md` | 本文档 |

---

## 3. 节点清单（node_id 是稳定标识，改名要同步 `web/rows-canvas.js`）

| node_id | 显示名 | 作用 | 输出类型 |
| --- | --- | --- | --- |
| `TelaWebUIModels` | Tela 模型与加速 | 选底模/文本编码器/视频 VAE/音频 VAE/图片 VAE，量化、Spark、步间缓存、显存预算、分窗预设 | `TELA_MODEL` |
| `TelaWebUILoraStack` | Tela LoRA 堆叠 | 多行 LoRA（开关/文件/强度/fold-branch-ref） | `TELA_LORAS` |
| `TelaWebUIRefModLoader` | Tela RefMod 加载 | 多行已有 RefMod（开关/名称/强度/份数） | `TELA_REFMODS` |
| `TelaWebUIRefModBuilder` | Tela RefMod 制作 | 用 IMAGE batch 现场制作 RefMod，写入后端 `data/refmods/` | `TELA_REFMODS` + 路径 |
| `TelaWebUIShot` | Tela 镜头 | 多镜头分镜，一行一镜（提示词/时长/是否衔接上一镜） | `TELA_SHOTS` |
| `TelaWebUIInpaint` | Tela 局部重绘 / 修脸 | 底图 + 遮罩 + denoise / diff-diffusion / facefix | `TELA_INPAINT` |
| `TelaWebUIRender` | Tela 渲染 | 主节点：组装 RenderRequest → `POST /api/jobs` → SSE → 取回成片 | IMAGE + VIDEO + 成片路径 + 任务信息 |
| `TelaWebUIFreeVram` | Tela 释放显存 | 调 `POST /api/vram/free`（真正有效的前提是后端跑着 `tela serve`） | 字符串 |

`TELA_*` 是 `io.Custom(...)` 的自定义 socket 类型名，必须全大写；它们只用于节点间连线（模型、LoRA、RefMod、镜头、局部重绘参数），不会传给后端。

---

## 4. 数据流（TelaWebUIRender.execute）

1. 收集所有参考素材：`ref_images`（IMAGE，batch 里每张拆开）/`ref_videos`（VIDEO）/`ref_audios`（AUDIO）/`ref_media_path`（已有文件绝对路径，一行一个）/`first_frame`/`last_frame`，全部落临时文件后 `POST /api/uploads`，拿后端返回的绝对路径（后端会强制改成 `<uuid>.<ext>`，避免中文名进 tela 命令行）。
2. 调 `request.build_render_request(values)` 组装 payload（字段名是 **camelCase**，见第 5 节），临时文件在 `finally` 里清理。
3. `POST /api/jobs` → 201 `{ job: { id, ... } }`。
4. 订阅 `GET /api/jobs/:id/stream`（SSE）：
   - `progress` → ComfyUI `ProgressBar.update_absolute`
   - `preview`（dataURL）→ 进度条缩略图
   - `done` / `error` → 结束
   - 流空闲每秒产出 `__idle__`，此时调 `throw_exception_if_processing_interrupted()`，用户点 ComfyUI 的取消/中断时 → `POST /api/jobs/:id/cancel` 后抛异常。
5. 成功：`_resolve_output()` 优先用后端记录里的 `outputPath`（同机路径），否则 `GET /api/outputs/:filename` 下载到 ComfyUI `output/tela/`。
6. 返回 `io.NodeOutput(image, video, output_path, info)`：
   - `H3-Image`：`image = media.load_image(path)`，video 为 `None`
   - 视频：`image = 第一帧`，`video = InputImpl.VideoFromFile(path)`（这个 Video 对象**自带音频分量**，接 ComfyUI 的 `SaveVideo` 不会丢声音；之前「没声音」的根因是节点 `audio_mode=none`，不是输出问题）

---

## 5. 命名对照表（最重要的部分）

### 5.1 哨兵字符串（ComfyUI 下拉框不能为空，所以用中文哨兵占位）

`request.py` 顶部定义，**发请求前全部剥掉**：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `AUTO` | `(自动)` | 留空，由后端/引擎默认决定 |
| `NONE` | `(关闭)` | 仅 `image_vae` 用：映射成 `"off"` |
| `DEFAULT` | `(默认)` | sampler/pix_fmt/spark/step_cache/vram_budget/lora mode 等「不传」 |

数值约定：
- `steps = 0` → 不传 `steps`（引擎默认）
- `cfg = 0` → 不传 `cfg`（引擎默认）
- `seed = -1` → 随机
- 各节点有默认值：`mode=Ref2VA`、`width=1280`、`height=704`、`seconds=5.0`、`steps=8`、`cfg=1.0`、`seed=-1`、`crf=18`、`audio_mode=generate`

### 5.2 控件 → RenderRequest 字段 → tela CLI 参数

节点 payload 用 camelCase（对应后端 `server/src/types.ts` 的 `RenderRequest`）；tela CLI 用 kebab-case。

| 节点控件 | payload 字段（camelCase） | tela CLI（后端翻译后） | 备注 |
| --- | --- | --- | --- |
| `mode` | `mode` | 模式由参数组合推断 | 取值严格为 `T2VA` / `FL2VA` / `Ref2VA` / `H3-Image` |
| `prompt` | `prompt` | `--prompt @file` | 多镜头时可为空，镜头自带提示词 |
| `negative_prompt` | `negativePrompt` | `--prompt-neg @file` | |
| `width` + `height` | `width` + `height` | `--size WxH` | 节点侧 `align_size()` 先把值就近吸附到 32 的倍数（1920×1080 → 1920×1088）；后端**会拒绝**非 32 倍数 |
| `seconds` | `frames`（由秒换算） | `--frames N` | 24 FPS，必须满足 `17k+5`（5/22/39/56/73/90/107/124…）；`H3-Image` 固定 1 帧；**接了 Tela 镜头时这一项只做兜底**，见 5.4 |
| `sampler` | `sampler` | `--sampler` | 9 种：lcm/euler/piflow/res_multistep/er_sde/euler_ancestral/dpmpp_2m/dpmpp_2m_sde/dpmpp_3m_sde |
| `steps` | `steps` | `--steps` | 0 不传 |
| `cfg` | `cfg` | `--cfg` | 0 不传 |
| `seed` | `seed` | `--seed` | -1 随机 |
| `crf` | `crf` | `--crf` | 合法 0–51，默认 18；**-1 非法，后端 400** |
| `pix_fmt` | `pixFmt` | `--pix-fmt` | `yuv420p` / `yuv444p` |
| `audio_mode` | `audio` | `--audio` | `forced` / `generate` / `none`；选 `path` 时填 `audio_path`，payload 里 `audio` 直接是绝对路径 |
| `audio_path` | `audio`（路径） | `--audio <path>` | 仅 `audio_mode=path` 时使用，扩展名必须是音频 |
| `ref_images` / `ref_videos` / `ref_audios` / `ref_media_path` | `refs: [{absPath, kind?}]` | `--ref <path>[:WxH\|Xmp]` | 后端按扩展名判 kind；`T2VA` 只允许音频 ref；`FL2VA` 禁止图片/视频 ref |
| `first_frame` / `last_frame` | `firstFrame` / `lastFrame` | `--first-frame` / `--last-frame` | **仅 FL2VA**；与图片/视频 ref 互斥；必须是图片 |
| `model.checkpoint` | `checkpoint` | `--checkpoint` | node 里显示名形如 `视频 · xxx.safetensors`，execute 时经 `_resolve_asset()` 换回绝对路径 |
| `model.text_encoder` | `textEncoder` | `--text-encoder` | 同上 |
| `model.video_vae` | `videoVae` | `--video-vae` | |
| `model.audio_vae` | `audioVae` | `--audio-vae` | |
| `model.image_vae` | `imageVae` | `--image-vae` | `(关闭)` → `"off"`；`(自动)` → 不传 |
| `model.quant` | `quant` | `--quant dit=<x>` | 取值 auto/nvfp4/nvfp4a8/w4a8/int8/bf16；**sm_120 禁用 w4a4** |
| `model.spark` | `spark` | `--spark` | on/off |
| `model.step_cache` | `stepCache` | `--step-cache` | off/reuse/tea/taylor |
| `model.vram_budget` | `vramBudget` | `--vram-budget` | auto/6gb/8gb/12gb/16gb/24gb，默认 16gb |
| `model.window_preset` | `windowPreset` + 可能 `windowFrames/windowOverlap` | `--window-frames` / `--window-overlap` | 预设解析在 `request.resolve_window_preset()`，见 5.5 |
| LoRA 行 | `loras: [{absPath, strength?, mode?}]` | `--lora path[:strength[:fold\|branch\|ref]]` | 一行不选或关开关就跳过；**一个都没有时后端显式传 `--lora none`** |
| RefMod 行 | `refmods: [{absPath, strength?, copies?}]` | `--refmod path[:strength[:copies]]` | `copies` 是「同一个 RefMod 注入几份」（1–10），**不是第几张参考图**；行顺序 = 提示词里 `<Picture N>` 的序号 |
| 镜头行 | `shots: [{prompt, promptNeg?, frames, seed?, cfg?, chain}]` | `--shots @shots.json` | 后端 `buildShotsJson()` 把 camelCase 翻成 `prompt/prompt_neg/frames/seed/cfg/chain/ref` |
| 局部重绘 | `canvas`、`mask:{absPath,invert?,grow?,feather?}`、`denoise?`、`diffDiffusion?`、`facefix?` | `--canvas` `--mask <p>:invert:grow=N:feather=N` `--denoise` `--diff-diffusion` `--facefix` | `mask` 必须配 `canvas`；`facefix` 必须同时有 canvas+mask |

### 5.3 校验规则（`request.py` 已镜像后端，改任何一条要两边一起改）

- `prompt` 与 `shots` 至少有一个非空；`H3-Image` 不允许 shots
- 镜头最多 32 个；镜头帧数必须 `17k+5`；**镜头 1 的 `chain` 恒为 false**
- `FL2VA`：必须有首帧；不能有图片/视频 ref
- `T2VA`：不能有图片/视频 ref（音频 ref 可以）
- `Ref2VA`：至少一个图片/视频 ref、RefMod 或 canvas
- 首帧/尾帧只允许 FL2VA
- `mask` 必须配 `canvas`；`facefix` 必须 canvas+mask
- `H3-Image` 的 canvas/mask 只能是图片
- RefMod 必须是 `.safetensors`，strength 0–1，copies 1–10
- RefMod 名称 `^[a-zA-Z0-9_-]{1,64}$`；`description`/`concept` 只允许可打印 ASCII（tela 按 ANSI 读命令行参数）
- 视频帧数：`frames >= 5` 且 `(frames-5) % 17 === 0`；`H3-Image` 只能 1

### 5.4 多镜头时「秒数」的语义（用户专门问过）

- 每个镜头的时长在自己的 `TelaWebUIShot` 行里填，换算成该镜的 `frames`
- `TelaWebUIRender.seconds` 不决定成片长度；它只用于：① 顶层 `--frames` 兜底；② `balanced`/`smooth` 分窗预设按「单镜长度」判断是否切窗
- 顶层 `frames = max(各镜 frames)`
- 衔接上一镜（`chain=true`）的镜头，后端 `buildShotsJson()` 会去掉图片/视频 ref，只保留音频 ref（FL2VA 首帧与 ref 互斥的约束）

### 5.5 分窗预设（`resolve_window_preset`）

| 预设 | 返回 (windowFrames, windowOverlap) |
| --- | --- |
| `auto` | `(None, None)` 不传 |
| `single` | `(frames, 0)` |
| `balanced` | 帧数 ≤124 返回 `(None, None)`，否则 `(124, 17)` |
| `smooth` | 帧数 ≤158 返回 `(None, None)`，否则 `(158, 34)` |
| `custom` | 直接用 DynamicCombo 里填的 `window_frames` / `window_overlap` |

---

## 6. 常驻 `tela serve` 调研结论（已实测，未实现）

### 6.1 背景

当前后端每个任务都 `spawn tela render`（`server/src/runner.ts`），冷启动慢。用户已批准「后端懒启动 `tela serve`，任务走异步 HTTP API，模型参数变化时重启 serve，不支持的请求回退 CLI，空闲自动 `/free`」。**这次没有动 `server/` 的任何代码。**

### 6.2 2026-12-08 实测（tela v0.5.8，RTX 5060 Ti 16GB，GPU 空闲）

用用户常用模型起了一个临时 serve（端口 8799）验证：

```bash
"bin/tela/tela.exe" serve --models data/tela-models --listen 127.0.0.1:8799 \
  --checkpoint "E:/ComfyUI-aki-v3/ComfyUI/models/diffusion_models/minimax_h3/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors" \
  --text-encoder "E:/ComfyUI-aki-v3/ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors" \
  --video-vae "E:/ComfyUI-aki-v3/ComfyUI/models/vae/minimax/minimax_h3_video_vae_int8_convrot.safetensors" \
  --audio-vae "E:/ComfyUI-aki-v3/ComfyUI/models/vae/minimax/minimax_h3_audio_vae_fp32.safetensors" \
  --vram-budget 16gb
```

- 启动到 `/health` 返回 `"ready":true` 只用了 **≈9 秒**（日志 `tela serve: listening on 127.0.0.1:8799 ... ready_s=8.98`）；text encoder 是 mmap 流式加载，不要求整份进显存
- `/health` 返回关键字段：`ok`、`ready`、`model`（checkpoint 文件名）、`vram_free_mb`、`vram_total_mb`、`renders`、`jobs_queued`、`jobs_in_progress`、`preload_codecs`、`version`
- 提交后 `GET /v1/videos/{id}` 轮询：`status`（queued/in_progress/completed/failed）、`progress`（0–100）、`elapsed_s`、`error`、`frames`、`seconds`、`size`、`model`
- 探测完已 **停止 serve 进程并删除 `data/probe/`**，GPU 已归还

### 6.3 `POST /v1/videos` 字段支持矩阵（逐字段用「类型错误是否立刻 400」实测）

**被识别并校验的字段**（snake_case，与 CLI 不同）：

`prompt`、`negative_prompt`、`prompt_neg`、`cfg` / `guidance_scale`、`sampler`、`steps`、`seed`、`quant`（string 或 string 数组）、`options`（string 数组）、`preset`、`vram_budget`、`gpu_limit`、`image_vae`、`audio`（**只接受 forced/generate/none，不接受路径**）、`ref_mask`、`ref_cache`、`remake`、`pins`、`keyframe_until`、`window_frames`、`window_overlap`、`window_rope`、`window_blend`、`crf`（0–51）、`pix_fmt`、`mask`、`images`、`videos`、`audios`、`refs`、`first_frame`、`last_frame`、`input_reference`、`width` + `height`、`size`（`WxH` 或 `Xmp`）、`seconds`、`frames`

**被静默忽略的字段**（提交 202，但不会生效，最危险）：

- `canvas`（局部重绘底图）
- `shots`（多镜头分镜）
- `refmod` / `refmods`（RefMod 注入）

**实测校验行为**：

- `frames` 必须 ≥ 2；`seconds` 必须在 `(0, 120]`
- `width=33` 也能提交（serve **不**做 32 倍数校验，节点/后端侧仍要保证）
- `audio` 传路径 → 400：`'audio' must be forced, generate, or none`
- `crf=99` → 400：`'crf' must be in [0, 51]`
- `window_frames=-1` → 400
- `quant=123` → 400：`'quant' must be a string or array of strings`

**结论：`/v1/videos` 无法覆盖「分镜 / RefMod / 局部重绘」三类请求，这三类必须回退 CLI `tela render`。**

### 6.4 其他端点

| 端点 | 行为 |
| --- | --- |
| `POST /free` | 释放显存（文档口径：按需归还约 12.69 GiB，恢复很快；用于空闲时把 GPU 让给 ComfyUI） |
| `GET /v1/videos/{id}/content` | 下载 mp4 字节 |
| `DELETE /v1/videos/{id}` | 删除任务；**`in_progress` 时返回 409**（取消只能杀 serve 进程，代价是丢热态） |
| `POST /render` | 已废弃同步 shim，会提示改用 `/v1/videos` |
| `GET /v1/models` | 模型列表 |

### 6.5 建议的实现方案（给下一位）

只改 `server/`，**不要在节点包里实现**（节点包只认 WebUI 后端）：

1. 新增 `server/src/serve.ts`（单例管理器）：懒启动、按「模型级参数指纹」复用/重启、健康等待（日志转发到当前任务）、提交 `POST /v1/videos`、1s 轮询进度、`/content` 流式写入 `job.outputPath`、完成后 `DELETE`、空闲计时器 `POST /free`（建议 30–120s）、`stop()`。
2. 指纹（变化就重启 serve）至少包含：`checkpoint`、`textEncoder`、`videoVae`、`audioVae`、`imageVae`、`quant`、`spark`、`stepCache`、`vramBudget`、`loras`、`modelsDir`、`servePort`。`sampler/steps/cfg/seed/crf/pixFmt/window_*/refs/first_frame/last_frame/audio(mode)` 是每请求字段，不用重启。
3. **可用常驻的请求**：视频模式、无 `shots`、无 `refmods`、无 `canvas`/`mask`、`audio` 不是路径（`audio_mode=path` 回退 CLI）。其余一律 CLI。
4. 回退 CLI 前先 `POST /free`（避免 serve 占着显存和 CLI 打架），serve 进程留着下次复用。
5. 取消：先试 `DELETE /v1/videos/{id}`；409（in_progress）就 `stop()` 杀 serve，标记任务 cancelled，下次任务重新拉起。
6. 端口上如果已有**不是本管理器启动**的 serve（用户自己开的），不要劫持：对比 `/health.model` 也不可靠，直接回退 CLI，并 log 一次提示。
7. 配置：`Config` 加 `residentEngine: boolean`（默认建议 `true`），合并校验用 boolean；前端 `SettingsDialog` 加一个 checkbox（参考 `web/src/components/Composition.tsx` 的 `check-row` 样式）；`/api/health` 的 `serveRunning` 已有，无需改。
8. 服务关闭：在 `server/src/routes/index.ts` 的 `preClose` 里 `jobs.close()` 之后调 `serveManager.stop()`。
9. 测试：把「指纹计算 / 请求资格判断 / payload 组装」写成纯函数放 `serve.ts` 并导出，加 `server/tests/serve.test.ts`（不需要真起进程）。

### 6.6 风险提示

- serve 常驻会占显存；用户同时用 ComfyUI 跑别的模型时必须靠空闲 `/free` 让出 GPU。`/free` 的实际行为（是否只腾 GPU、权重留 host）在 v0.5.8 上未做长时间压力验证，实现后要实测「渲染完立刻开 ComfyUI 加载大模型」不 OOM。
- `/v1/videos` 对未知字段静默忽略，**千万别把 `shots/refmod/canvas` 发过去**，否则会静默渲染出错误结果。
- 多任务串行：现有 `JobQueue` 本来就是单任务串行，serve 的 queued 队列不会被打满。

---

## 7. 当前状态与已知问题

### 7.1 已完成

- 8 个节点全部可用；junction 已装；下拉列表从后端 `/api/models`、`/api/refmods` 动态拉取（失败缓存 10s，后端离线时只有 `(自动)`）
- 多镜头分镜：镜头 Prompt/时长/衔接、镜头 1 强制不衔接、顶层帧数取最长镜
- 「去掉 megapixels/aspect」改造：改为 `width`/`height` 两个 INT 控件（可右键转为输入接分辨率选择器），值就近吸附 32 网格
- 音频：VIDEO 输出自带音频分量，`SaveVideo` 可保留；之前的无声是 `audio_mode=none`
- 默认值按用户要求调整：`mode=Ref2VA`、`steps=8`、`cfg=1.0`、`audio_mode=generate`（其余默认未动）
- 纯标准库测试 42 个通过：

```bash
PYTHONIOENCODING=utf-8 "E:/ComfyUI-aki-v3/python/python.exe" -m unittest discover -s los-tela-nodes/tests -v
```

### 7.2 未解决 / 待办（按优先级）

1. **常驻 serve 模式**：用户已批准，实现方案见第 6 节，代码未动。
2. **生成速度**：实测约 0.23–0.31 fps；主要瓶颈是 16GB 显卡上 27GB 的 `qwen3vl_32b_minimax_h3_int8_convrot` 文本编码器（大量换页），其次没有开 step-cache。建议顺序：① 上常驻 serve；② 换小/高效文本编码器；③ 开 `step_cache`。
   可用替代（已验证 HF 与 hf-mirror 链接 200，**未下载，模型目录只读，别替用户搬文件**）：
   - NVFP4-AWQ（15.69GB）：`Comfy-Org/MiniMax-H3` 的 `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
   - W4A8/INT4（14.73GB）：`sfumato-ai/MiniMax-H3-INT4` 的 `qwen3vl_32b_minimax_h3_int4.safetensors`
3. **量化只暴露 DiT**：后端 `buildRenderArgs()` 只发 `--quant dit=<x>`；没有暴露 `vae-video-dec=int8` 等分项量化（`int4` 版在 sm_120 上被禁）。
4. **crf 没有「-1 = 不传」语义**：节点最小值是 0，用户填过 -1 被后端 400。若需要「交给引擎默认」，要改节点 schema 最小值 + `request.py` 的省略逻辑 + 后端校验。
5. **音频没有独立输出**：渲染节点只有 IMAGE/VIDEO/路径/信息四个输出；如需把 tela 生成的音轨单独当 AUDIO 用，需要新增 `io.Audio.Output` 并从成片里抽音轨（PyAV / ffmpeg）。
6. **`web/rows-canvas.js` 是补丁式实现**：monkey-patch `node.configure`、依赖 `dynamic_group_row`、`${group}.$canvas_add/remove` 等内部命名；ComfyUI 前端升级后要回归测试三个行节点（LoRA 堆叠/镜头/RefMod 加载）。
7. **取消响应粒度**：ComfyUI 中断只在 SSE 空闲（1s）时检查一次；任务提交后在 serve 模式下响应会更快（轮询 1s），但 CLI 模式只能等下一行日志。
8. **节点包尚未入库**：整个目录 untracked，建议尽快 commit；`.gitignore` 的 `__pycache__/` 改动也未提交。
9. **H3-Image 不能走常驻**：图片模式用的是另一套 checkpoint/image VAE，且 `/v1/videos` 管视频，保持 CLI 即可。

---

## 8. 约束与雷区（务必遵守）

- `E:\ComfyUI-aki-v3\ComfyUI\models` **严格只读**：不要移动/改名/复制/删除其中任何文件；后端扫描也是只读。
- RTX 5060 Ti 是 Blackwell `sm_120`：**禁止 `w4a4` 和 `vae-video-dec=int4`**；UI/校验里也只给 `auto/nvfp4/nvfp4a8/w4a8/int8/bf16`。
- 默认 `--vram-budget 16gb`（12gb 作为回退选项），不要改成更高。
- 不要把不可信 prompt 拼进 shell 命令：后端用 `spawn(shell:false)` + `@promptFile`；节点上传文件名由后端改成 UUID（ASCII）。
- 所有给 tela 的路径必须是 Windows 绝对路径；参考素材路径里不要出现中文（ComfyUI 临时文件已用 `tela-<uuid>` 命名）。
- 不要为测试擅自重启用户的 ComfyUI（需要重启时先说明）。不要往只读模型目录下载模型。
- 后端端口 3001、serve 默认端口来自 `config.servePort`（默认 8765），探测用临时端口（如 8799）记得用完杀掉。
- 本项目 UI 约束：改前端必须读 `DESIGN.md` 与 `.agents/skills/impeccable`、`web-design-guidelines`。

---

## 9. 快速上手清单（给接手的模型）

1. `git status` 看未提交内容 → 先 commit `los-tela-nodes/` 与脚本，再动手。
2. 跑测试确认基线：`PYTHONIOENCODING=utf-8 "E:/ComfyUI-aki-v3/python/python.exe" -m unittest discover -s los-tela-nodes/tests`（42 passed）。
3. 后端基线：仓库根 `npm test`、`npm run typecheck`。
4. 若继续做常驻 serve：先读 `server/src/runner.ts`（`runRender`、`engineState`、`serveRequest`、`isServeRunning`、`freeVram`）、`server/src/jobs.ts`、`server/src/config.ts`、`server/src/tela-args.ts`，再按第 6.5 节实现。
5. 手动联调：起后端 → 起 ComfyUI → 用 `Tela 渲染` 节点跑一个 22 帧小任务（约 1 秒）验证上传/SSE/成片；再用多镜头 + RefMod + 局部重绘各跑一次（这三类走 CLI，不会被常驻影响）。
6. 需要探测 tela serve 时：参考 6.2 的命令，端口换成 8799，探测完 `kill` 进程并清理临时目录。

---

## 10. 关键文件锚点

- 节点定义与执行：`los-tela-nodes/nodes.py`（`TelaWebUIRender` 在 480 行附近，`execute` 在 543 行附近）
- 纯逻辑：`los-tela-nodes/request.py`（`build_render_request` 151 行、`build_shot` 109 行、`align_frames` 58 行、`align_size` 73 行、`resolve_window_preset` 90 行）
- HTTP/SSE：`los-tela-nodes/tela_client.py`（`submit_job` 133 行、`stream_job` 151 行、`upload` 87 行）
- 后端参数翻译：`server/src/tela-args.ts`（`validateRenderRequest` 117 行、`buildRenderArgs` 200 行）
- 后端执行：`server/src/runner.ts`（`runRender` 219 行、`buildShotsJson` 147 行、`serveRequest` 311 行、`freeVram` 327 行）
- 后端配置：`server/src/config.ts`（`defaultConfig` 15 行、`mergeConfig` 61 行）
- 前端设置面板：`web/src/components/UtilityBar.tsx`（`SettingsDialog` 62 行）
- 经典画布补丁：`los-tela-nodes/web/rows-canvas.js`（`GROUPS` 7 行、`install` 110 行）
