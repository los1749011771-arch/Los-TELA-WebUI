"""los-tela-nodes：把 Tela WebUI 后端（/api/jobs）暴露成 ComfyUI 节点图里的节点。

安装：把本目录联接（junction）到 ComfyUI 的 custom_nodes 下，例如
  scripts/install-comfyui-nodes.ps1
后端地址默认读环境变量 TELA_WEBUI_URL，否则 http://127.0.0.1:3001。
"""

from .nodes import TelaWebUIExtension, comfy_entrypoint  # noqa: F401

WEB_DIRECTORY = "./web"
