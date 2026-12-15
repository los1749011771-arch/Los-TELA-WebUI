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

function Save-TelaAsset([string]$assetUrl, [string]$destination) {
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($curl) {
        & $curl.Source -C - -fL --retry 5 -o $destination $assetUrl
        if ($LASTEXITCODE -ne 0) {
            throw "下载失败（curl 退出码 $LASTEXITCODE）：$assetUrl"
        }
    } else {
        Invoke-WebRequest -Uri $assetUrl -OutFile $destination -UseBasicParsing
    }
}

function Install-TelaEngine {
    $releaseBase = 'https://github.com/sfumato-ai/tela/releases/download/v0.5.19/'
    $archiveName = 'tela-windows-x86_64-cu128.zip'
    $nvidiaSmi = Get-Command nvidia-smi.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($nvidiaSmi) {
        $smiOutput = (& $nvidiaSmi.Source 2>$null) -join "`n"
        if ($smiOutput -match 'CUDA Version:\s*(\d+)\.(\d+)') {
            $cudaMajor = [int]$Matches[1]
            $cudaMinor = [int]$Matches[2]
            if ($cudaMajor -gt 13 -or ($cudaMajor -eq 13 -and $cudaMinor -ge 0)) {
                $archiveName = 'tela-windows-x86_64-cu134.zip'
            }
        }
    }
    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('los-tela-' + [guid]::NewGuid().ToString('N'))
    $archive = Join-Path $tempDir $archiveName
    $sums = Join-Path $tempDir 'SHA256SUMS.txt'
    $extracted = Join-Path $tempDir 'extracted'
    try {
        New-Item -Path $tempDir -ItemType Directory -Force | Out-Null
        Write-Host "正在下载 tela v0.5.19 ($archiveName) 及 SHA256 校验文件……"
        Save-TelaAsset ($releaseBase + $archiveName) $archive
        Save-TelaAsset ($releaseBase + 'SHA256SUMS.txt') $sums

        $expectedHash = $null
        $escapedArchive = [regex]::Escape($archiveName)
        foreach ($line in Get-Content -LiteralPath $sums) {
            if ($line -match "^([A-Fa-f0-9]{64})\s+\*?$escapedArchive\s*$") {
                $expectedHash = $Matches[1]
                break
            }
        }
        if (!$expectedHash) { throw "SHA256SUMS.txt 中未找到 $archiveName 的校验值。" }
        $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
        if ($actualHash -ine $expectedHash) { throw '下载文件的 SHA256 校验失败。' }

        Expand-Archive -LiteralPath $archive -DestinationPath $extracted -Force
        $engine = Get-ChildItem -LiteralPath $extracted -Filter 'tela.exe' -File -Recurse |
            Select-Object -First 1
        if (!$engine) { throw '压缩包中未找到 tela.exe。' }

        $installDir = Join-Path $repoDir 'bin\tela'
        New-Item -Path $installDir -ItemType Directory -Force | Out-Null
        Get-ChildItem -LiteralPath $engine.DirectoryName -Force |
            Where-Object { $_.Name -ne 'tela.exe' } |
            Copy-Item -Destination $installDir -Recurse -Force
        Copy-Item -LiteralPath $engine.FullName -Destination $installDir -Force
        if (!(Test-Path -LiteralPath (Join-Path $installDir 'tela.exe') -PathType Leaf)) {
            throw '安装后未找到 bin\tela\tela.exe。'
        }
        Write-Host "tela v0.5.19 ($archiveName) 已完成下载、SHA256 校验和安装。" -ForegroundColor Green
    } finally {
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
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

    if (!(Test-Path -LiteralPath 'bin\tela\tela.exe' -PathType Leaf)) {
        do {
            $downloadChoice = Read-Host '未检测到推理引擎 bin\tela\tela.exe（不安装将仅以演示模式运行）。是否现在自动从 GitHub 下载 tela v0.5.19 并校验安装？[Y/n]'
        } while ($downloadChoice -notmatch '^(?:[YyNn])?$')
        if ($downloadChoice -eq '' -or $downloadChoice -match '^[Yy]$') {
            try {
                Install-TelaEngine
            } catch {
                Write-Host "引擎下载或安装失败：$($_.Exception.Message)" -ForegroundColor Yellow
                Write-Host '可手动下载：https://github.com/sfumato-ai/tela/releases/tag/v0.5.19' -ForegroundColor Yellow
                do {
                    $mockChoice = Read-Host '是否继续以演示模式启动？[Y/n]'
                } while ($mockChoice -notmatch '^(?:[YyNn])?$')
                if ($mockChoice -match '^[Nn]$') { throw '已取消启动。' }
                Write-Host '将以演示模式启动。' -ForegroundColor Yellow
            }
        } else {
            Write-Host '已跳过引擎下载，将以演示模式启动。'
        }
    }

    $serverEntry = 'server/dist/src/index.js'
    $buildEntries = @{ server = $serverEntry; web = 'web/dist/index.html' }
    foreach ($project in @('server', 'web')) {
        if (!(Test-Path -LiteralPath "$project/node_modules" -PathType Container) -or
            ($project -eq 'server' -and !(Test-Path -LiteralPath 'server/node_modules/onnxruntime-node/package.json'))) {
            Write-Host "正在安装 $project 依赖……"
            Invoke-Npm $project @('ci')
        }
        $needsBuild = !(Test-Path -LiteralPath $buildEntries[$project] -PathType Leaf)
        if (!$needsBuild) {
            $buildTime = (Get-Item -LiteralPath $buildEntries[$project]).LastWriteTimeUtc
            $newerSource = Get-ChildItem -LiteralPath "$project/src" -File -Recurse -ErrorAction SilentlyContinue |
                Where-Object { $_.LastWriteTimeUtc -gt $buildTime } | Select-Object -First 1
            $pkgNewer = (Test-Path -LiteralPath "$project/package.json") -and ((Get-Item -LiteralPath "$project/package.json").LastWriteTimeUtc -gt $buildTime)
            if ($newerSource -or $pkgNewer) { $needsBuild = $true }
        }
        if ($needsBuild) {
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
