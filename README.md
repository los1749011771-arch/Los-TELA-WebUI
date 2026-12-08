# Los-TELA-WebUI

独立的本地 MiniMax-H3 可视化工作台，基于 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) v0.5.8。无需 ComfyUI 工作流。

## 功能

- 支持 T2VA、FL2VA、Ref2VA 视频生成和 H3-Image 图像生成。
- 统一提示词与多镜头分镜（`--shots`）：按秒设置每镜时长，可勾选「衔接上一镜」。
- 可复用的潜空间模块 RefMod：拖拽调整 `<Picture N>` 顺序，在弹窗中制作、编辑，保存在 `data/refmods/`。
- 局部重绘与高细节 FaceFix：支持 `--canvas`、`--mask`、`--denoise`、`--diff-diffusion`、`--facefix`。
- 实时去噪预览、多窗口进度、RTX 50xx（`sm_120`）参数保护，以及一键释放显存。

## 运行条件

- Windows x86_64、NVIDIA GPU，以及支持 CUDA 12.8+ 或 13.0+ 的驱动。
- [Node.js 26+](https://nodejs.org/)。
- FFmpeg 和 ffprobe 已安装并加入 `PATH`。
- `tela v0.5.8`：放在 `bin/tela/tela.exe`。如果缺少，启动器会询问是否从 GitHub 自动下载并校验；也可从 [官方 v0.5.8 Release](https://github.com/sfumato-ai/tela/releases/tag/v0.5.8) 手动下载。跳过安装时可使用演示模式。

## 快速开始

```powershell
git clone https://github.com/los1749011771-arch/Los-TELA-WebUI.git
cd Los-TELA-WebUI
```

双击 `启动 Tela WebUI.bat`。首次启动会自动安装 Node 依赖、构建项目，并在浏览器打开 <http://127.0.0.1:3001>。

模型可复用现有 ComfyUI 的 `models` 目录（严格只读），在右上角「模型路径」或「设置」中配置；也可通过内置「模型路径与下载向导」使用独立的 `models/` 目录。

## 本地数据

`outputs/`、`uploads/`、`bin/`、`data/` 和 `models/` 均被 Git 忽略，不会随仓库提交或推送。请自行备份需要保留的输出与配置。
