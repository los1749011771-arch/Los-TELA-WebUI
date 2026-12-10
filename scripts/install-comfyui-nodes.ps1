# 把 los-tela-nodes/ 节点包以目录联接（junction）方式装进 ComfyUI 的 custom_nodes。
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts/install-comfyui-nodes.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/install-comfyui-nodes.ps1 -ComfyUIRoot 'D:\ComfyUI\ComfyUI'
#   powershell -ExecutionPolicy Bypass -File scripts/install-comfyui-nodes.ps1 -Remove
param(
    [string]$ComfyUIRoot = '',
    [string]$Name = 'los-tela-nodes',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ComfyUIRoot)) {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = '请选择 ComfyUI 根目录（包含 main.py 的文件夹，或整合包外层目录）'
    try {
        if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK -or [string]::IsNullOrWhiteSpace($dialog.SelectedPath)) {
            throw '已取消选择。也可以通过 -ComfyUIRoot 参数指定 ComfyUI 根目录。'
        }
        $ComfyUIRoot = $dialog.SelectedPath
    } finally {
        $dialog.Dispose()
    }
}

if (-not (Test-Path (Join-Path $ComfyUIRoot 'main.py')) -and (Test-Path (Join-Path $ComfyUIRoot 'ComfyUI\main.py'))) {
    $ComfyUIRoot = Join-Path $ComfyUIRoot 'ComfyUI'
}

$packageDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'los-tela-nodes'
$customNodes = Join-Path $ComfyUIRoot 'custom_nodes'
$target = Join-Path $customNodes $Name

if (-not (Test-Path (Join-Path $ComfyUIRoot 'main.py'))) {
    throw "在 $ComfyUIRoot 下找不到 main.py，请用 -ComfyUIRoot 指定 ComfyUI 根目录。"
}
if (-not (Test-Path $packageDir)) {
    throw "找不到节点包目录：$packageDir"
}

if (Test-Path $target) {
    $item = Get-Item $target -Force
    $isJunction = $item.Attributes -band [IO.FileAttributes]::ReparsePoint
    if (-not $isJunction) {
        throw "$target 已存在且不是目录联接，为避免覆盖你的文件已中止。"
    }
    if ($Remove) {
        cmd.exe /c rmdir "$target"
        if ($LASTEXITCODE -ne 0) { throw "删除联接失败：$target" }
        Write-Host "已移除联接：$target"
        return
    }
    $current = (Get-Item $target -Force).Target
    if ($current -and ([IO.Path]::GetFullPath($current) -eq [IO.Path]::GetFullPath($packageDir))) {
        Write-Host "联接已存在且指向本仓库，无需重复安装：$target"
        return
    }
    throw "$target 已指向 $current，请先手动处理或换一个 -Name。"
}

if ($Remove) {
    Write-Host "没有需要移除的联接：$target"
    return
}

New-Item -ItemType Junction -Path $target -Value $packageDir | Out-Null
Write-Host "已安装：$target -> $packageDir"
Write-Host "下一步：重启 ComfyUI；需要时设置环境变量 TELA_WEBUI_URL（默认 http://127.0.0.1:3001）。"
