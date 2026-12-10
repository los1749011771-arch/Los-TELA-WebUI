# Los-TELA-WebUI

独立的本地 MiniMax-H3 可视化工作台，基于 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) v0.5.18。无需依赖 ComfyUI 即可独立出图出视频，同时附带轻量级 ComfyUI 节点包 `los-tela-nodes`。

## 功能

- 支持 T2VA、FL2VA、Ref2VA 视频生成和 H3-Image 图像生成。
- **常驻推理引擎（`tela serve`）**：后端按模型指纹懒启动并热复用常驻进程，跳过冷启动；分镜、RefMod、局部重绘与图片模式自动回退 CLI；空闲 60 秒自动释放显存，也可一键手动释放。
- **速度与显存优化**：同系列文本编码器默认优先选用 NVFP4 版本，支持视频 VAE 解码量化（`int8` / `int8:bf16`）与多步缓存（`tea` / `reuse` / `taylor`）。
- 统一提示词与多镜头分镜（`--shots`）：按秒设置每镜时长，可勾选「衔接上一镜」。
- 可复用的潜空间模块 RefMod：拖拽调整 `<Picture N>` 顺序，在弹窗中制作、编辑，保存在 `data/refmods/`。
- 局部重绘与高细节 FaceFix：支持图像/视频底图与遮罩（`--canvas`、`--mask`、`--denoise`、`--diff-diffusion`、`--facefix`）。
- 实时去噪预览、多窗口进度、RTX 50xx（`sm_120`）参数保护，以及一键释放显存。

## 运行条件

- Windows x86_64、NVIDIA GPU，以及支持 CUDA 12.8+ 或 13.0+ 的驱动。
- [Node.js 26+](https://nodejs.org/)。
- FFmpeg 和 ffprobe 已安装并加入 `PATH`。
- `tela v0.5.18`：放在 `bin/tela/tela.exe`。如果缺少，启动器会询问是否从 GitHub 自动下载并校验；也可从 [官方 v0.5.18 Release](https://github.com/sfumato-ai/tela/releases/tag/v0.5.18) 手动下载（CUDA 13.0+ 驱动推荐 `cu134` 版本以开启 `L2::cache_hint`）。跳过安装时可使用演示模式。

## 快速开始

```powershell
git clone https://github.com/los1749011771-arch/Los-TELA-WebUI.git
cd Los-TELA-WebUI
```

双击 `启动 Tela WebUI.bat`。首次启动会自动安装 Node 依赖、构建项目，并在浏览器打开 <http://127.0.0.1:3001>（后续拉取源码更新后再次启动也会自动检测并重新构建）。

模型可复用现有 ComfyUI 的 `models` 目录（严格只读），在右上角「模型路径」或「设置」中配置；也可通过内置「模型路径与下载向导」使用独立的 `models/` 目录。

## ComfyUI 节点包（`los-tela-nodes`）

本仓库附带全中文 ComfyUI 节点包 `los-tela-nodes/`（路线 B：节点只负责表单提交与回传，模型扫描、常驻 `tela serve`、CLI 回退与显存管理均由 WebUI 后端统一完成）：

- **9 个节点**：`Tela 模型与加速`、`Tela LoRA 堆叠`、`Tela RefMod 加载`、`Tela RefMod 制作`、`Tela 镜头`、`Tela 局部重绘 / 修脸`、`Tela 渲染`（同时输出图像、视频、路径、信息与独立 `AUDIO` 音轨）、`Tela 释放显存`（支持 `AnyType` 任意数据透传，经过即释放显存，可直接串联到 RelayVSR 等后处理节点前）、`Tela PE 参考块`（自动适配 Gemma-4 提示词扩写参考占位符）。
- **安装到 ComfyUI**（通过目录联接，不复制文件）：
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts/install-comfyui-nodes.ps1
  ```
  未传 `-ComfyUIRoot` 时会弹窗让你选择 ComfyUI 根目录；卸载可加 `-Remove` 参数。

## 本地数据

`outputs/`、`uploads/`、`bin/`、`data/` 和 `models/` 均被 Git 忽略，不会随仓库提交或推送。请自行备份需要保留的输出与配置。
