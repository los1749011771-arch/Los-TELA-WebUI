$ErrorActionPreference = 'Stop'
$repoDir = Split-Path -Parent $PSScriptRoot
$url = 'http://127.0.0.1:3001'

function Test-TelaHealth {
    try {
        $health = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 2 -UseBasicParsing
        return ($health.ok -eq $true -and $health.engineMode -in @('real', 'mock'))
    } catch {
        return $false
    }
}

function Invoke-Npm([string]$project, [string[]]$npmArguments) {
    & npm.cmd --prefix $project @npmArguments
    if ($LASTEXITCODE -ne 0) {
        throw "npm 在 $project 中执行失败，退出码为 $LASTEXITCODE。"
    }
}

try {
    Set-Location -LiteralPath $repoDir
    if (Test-TelaHealth) {
        Write-Host "Tela WebUI 已在运行，正在打开浏览器。"
        Start-Process $url
        exit 0
    }

    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if (!$node) {
        throw '未找到 Node.js。请从 https://nodejs.org/ 安装 Node.js 26 或更新版本，确认已加入 PATH，然后重新双击启动。'
    }
    $nodeVersion = & $node.Source --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.') {
        throw '无法读取 Node.js 版本。请重新安装 Node.js 26 或更新版本。'
    }
    $nodeMajor = [int]$Matches[1]
    if ($nodeMajor -lt 20) {
        throw "当前 Node.js 版本为 $nodeVersion，低于启动器最低要求 20。请安装 Node.js 26 或更新版本。"
    }
    if ($nodeMajor -lt 26) {
        throw "当前 Node.js 版本为 $nodeVersion。此项目需要 Node.js 26 或更新版本，请升级后重新启动。"
    }

    $serverEntry = 'server/dist/src/index.js'
    $buildEntries = @{ server = $serverEntry; web = 'web/dist/index.html' }
    foreach ($project in @('server', 'web')) {
        if (!(Test-Path -LiteralPath "$project/node_modules" -PathType Container)) {
            Write-Host "正在安装 $project 依赖……"
            Invoke-Npm $project @('ci')
        }
        if (!(Test-Path -LiteralPath $buildEntries[$project] -PathType Leaf)) {
            Write-Host "正在构建 $project……"
            Invoke-Npm $project @('run', 'build')
        }
    }

    Write-Host '正在启动 Tela WebUI……'
    New-Item -Path 'data' -ItemType Directory -Force | Out-Null
    $env:PORT = '3001'
    $server = Start-Process -FilePath $node.Source -ArgumentList $serverEntry -WorkingDirectory $repoDir `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput 'data/launcher.stdout.log' `
        -RedirectStandardError 'data/launcher.stderr.log'
    $deadline = (Get-Date).AddSeconds(60)
    $ready = $false
    while ((Get-Date) -lt $deadline -and !$server.HasExited) {
        if (Test-TelaHealth) {
            $ready = $true
            break
        }
        Start-Sleep -Milliseconds 400
    }
    if (!$ready) {
        if (!$server.HasExited) { $server.Kill() }
        throw '服务启动失败或超时。请查看 data/launcher.stdout.log 和 data/launcher.stderr.log。'
    }

    Start-Process $url
    Write-Host "Tela WebUI 正在运行，已打开 $url。此窗口将显示服务状态。"
    $server.WaitForExit()
    throw "Tela WebUI 服务已退出，退出码为 $($server.ExitCode)。请查看 data 目录中的启动日志。"
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    Read-Host '按 Enter 键关闭窗口' | Out-Null
    exit 1
}
