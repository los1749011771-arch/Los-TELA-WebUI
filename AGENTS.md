# AGENTS.md — Tela WebUI Engineering & Architecture Contract

> **Verified Environment Date**: 2026-12-05  
> **Role**: Engineering & API specification for Codex CLI (`codex exec`) and Antigravity review.

---

## 1. Project Positioning

**Tela WebUI** is a standalone, local **MiniMax-H3** visual workbench wrapping [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela) (`v0.5.8`, zero-Python, bare-metal C++20/CUDA inference engine).

- **Decoupled from ComfyUI workflows**: Do NOT import, parse, or emulate ComfyUI node graphs. Focus exclusively on high-speed MiniMax-H3 video/image generation (`T2VA`, `FL2VA`, `Ref2VA`, `H3-Image`), model/LoRA selection, parameter ergonomics, live log streaming, output preview, and instant VRAM release.
- **UI & Design Authority**: Before writing or modifying any frontend code, Codex MUST read `DESIGN.md` and the skills in `.agents/skills/impeccable/SKILL.md` and `.agents/skills/web-design-guidelines/SKILL.md`.

---

## 2. Repository Structure & Ownership

```text
tela-webui/
├── AGENTS.md                 # This contract
├── DESIGN.md                 # Obsidian Darkroom UI & token spec
├── .agents/skills/           # impeccable + web-design-guidelines
├── server/                   # Node.js (v26+, ESM, TypeScript) + Fastify backend
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts          # Fastify server entry & plugin registration
│   │   ├── config.ts         # Persistent config (data/config.json)
│   │   ├── scanner.ts        # Read-only recursive model & whitelist LoRA scanner
│   │   ├── tela-args.ts      # Validation & `tela render` CLI arg builder
│   │   ├── runner.ts         # Real CLI/Serve runner + Mock fallback runner
│   │   ├── jobs.ts           # Job queue, history store (data/jobs.json), SSE bus
│   │   └── routes/           # REST & SSE route handlers
│   └── tests/                # Vitest unit & route tests
├── web/                      # React + Vite + TypeScript + Tailwind CSS frontend
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── src/
│   │   ├── styles/           # Design tokens & Obsidian Darkroom base CSS
│   │   ├── api/              # Typed API client & SSE stream hook
│   │   ├── lib/              # Frame (17k+5) & 32px-grid resolution math
│   │   ├── components/       # Workbench panels & reusable controls
│   │   └── App.tsx           # Top utility bar + 3-column workbench
│   └── tests/                # Vitest unit tests
├── bin/tela/                 # Local tela.exe binary (gitignored)
├── data/                     # Runtime config & job history JSON (gitignored)
├── outputs/                  # Rendered MP4/PNG outputs (gitignored)
└── uploads/                  # Uploaded reference images/videos/audio (gitignored)
```

---

## 3. Host Environment & Read-Only Asset Contract

- **OS**: Windows x86_64
- **GPU**: NVIDIA GeForce RTX 5060 Ti 16GB (Blackwell `sm_120`, native `NVFP4` / `NVFP4A8`, CUDA 13.0 driver)
- **Media Tools**: `ffmpeg` and `ffprobe` are installed and available on `PATH`.
- **Node.js**: v26+ (ESM + TypeScript).

### 3.1 Local ComfyUI Model Assets (Strictly Read-Only)
Default `modelsDir`: `E:\ComfyUI-aki-v3\ComfyUI\models`
- **NEVER** move, rename, copy, or delete files inside `E:\ComfyUI-aki-v3\ComfyUI\models`.
- **Recursive Scan + Full Absolute Paths**: User VAEs and LoRAs reside in nested subdirectories. The backend MUST scan recursively and pass **full absolute file paths** to `tela` (never bare filenames).

### 3.2 Strict Whitelist Directory Filtering
`loras\` contains incompatible models (`Krea2`, `Krea2-风格`, `MOSS-IMAGE`, `Qwen-Image-2.1`, `RelayVSR`, `Z-Image`). The scanner MUST enforce the following whitelist:

| Asset Type | Allowed Subdirectories (relative to `modelsDir`) | Notes |
| --- | --- | --- |
| **DiT Checkpoints** | `diffusion_models\minimax_h3\`, `diffusion_models\H3-IMAGE\` | `.safetensors` |
| **Text Encoders** | `text_encoders\` | Filter to H3/Qwen3VL-compatible files (e.g. matching `minimax_h3` or `qwen3vl`) |
| **Video / Audio / Image VAEs** | `vae\minimax\`, `vae\H3-IMAGE\` | Auto-classify `audio_vae`, `video_vae`, `image_vae` by filename |
| **H3 LoRAs** | `loras\MiniMaxH3\`, `loras\Pika_H3\`, `loras\H3-IMAGE\` | **Strictly ignore all other `loras\*` folders** |

---

## 4. RTX 5060 Ti (`sm_120`) Hard Guardrails

1. **Forbidden Quantization Modes**:
   - **NEVER** emit or allow `w4a4` or `vae-video-dec=int4` (rejected by `tela` on `sm_90+` / Blackwell `sm_120`).
   - Allowed `--quant` options in UI & backend validation: `auto` (omit flag), `nvfp4`, `nvfp4a8`, `w4a8`, `int8`.
2. **Windows 16GB VRAM Shadow Overhead ([Issue #37](https://github.com/sfumato-ai/tela/issues/37))**:
   - Default `--vram-budget` to `16gb` and expose `12gb` as a quick fallback toggle (alongside `auto`, `8gb`, `24gb`).

---

## 5. `tela` CLI & Server Interface Contract (`v0.5.8`)

### 5.1 Environment & Health
- `tela --version`
- `tela doctor --json --models "<modelsDir>"`

### 5.2 Render CLI (`tela render [flags]`)
- **Models**:
  - `--models <dir>`
  - `--checkpoint <absPath>`
  - `--text-encoder <absPath>`
  - `--video-vae <absPath>`
  - `--audio-vae <absPath>`
  - `--image-vae <auto|off|absPath>`
  - `--lora <absPath[:strength[:fold|branch|ref]]>` (repeatable; pass `--lora none` to clear presets when no LoRA is selected)
- **Mode & Media Inputs**:
  - `T2VA`: No `--first-frame`, `--last-frame`, or visual `--ref` (optional audio `--ref` or `--audio`).
  - `FL2VA`: `--first-frame <absPath>` and optional `--last-frame <absPath>`; requires `--frames >= 5`. **Mutually exclusive** with image/video `--ref`.
  - `Ref2VA`: One or more `--ref <absPath[:WxH|Xmp]>`. **Mutually exclusive** with `--first-frame` / `--last-frame`.
  - `H3-Image`: Static image mode; forces `--frames 1` and outputs `.png`.
- **Prompt & Output**:
  - `--prompt <text|@file>` (prefer `@tempFile` when prompt has newlines/quotes on Windows)
  - `--prompt-neg <text|@file>`
  - `--size <WxH|Xmp>` (`W` and `H` MUST be positive multiples of `32`)
  - `--frames <N>` (`1` for `H3-Image`; for video, `>= 5` and aligned to `17k + 5`: `5, 22, 39, 56, 73, 90, 107, 124, ...`)
  - `--seed <N>` (`-1` for random)
  - `--audio <forced|generate|none|absPath>`
  - `-o <absPath>`
  - `--crf <0..51>` (default `18`)
  - `--pix-fmt <yuv420p|yuv444p>`
  - `--canvas <absolute image|video path>` (image only for `H3-Image`)
  - `--mask <absolute image|video path>[:invert][:grow=<0..512>][:feather=<0..512>]` (requires canvas; image only for `H3-Image`)
  - `--denoise <0..1>` and `--diff-diffusion <auto|on|off>` for localized inpainting
  - `--facefix` (requires canvas and mask)
  - `--shots @<shots.json>` for up to 32 video storyboard shots; shot prompts may replace an empty top-level prompt
  - Repeatable `--refmod <absolute .safetensors path>[:strength[:copies]]` (`strength` 0..1, `copies` 1..10)
- **RefMod builder**: `tela refmod --models <bridgeDir> --ref <absolute media path[:size]> ... -o <data/refmods/name.safetensors>` with optional `--concept`, `--description`, `--retention`, `--mask`, `--size`, and `--dtype`. Built assets live only in Tela WebUI's `data/refmods/`.
- **Sampling & Acceleration**:
  - `--sampler <lcm|euler|piflow|res_multistep|er_sde|euler_ancestral|dpmpp_2m|dpmpp_2m_sde|dpmpp_3m_sde>`
  - `--steps <N>`
  - `--cfg <float>`
  - `--quant <part>=<type>` (validated against `sm_120` guardrails)
  - `--spark <on|off>`
  - `--step-cache <off|reuse|tea|taylor>`
  - `--vram-budget <auto|6gb|8gb|12gb|16gb|24gb>`
  - `--window-frames <N>`
  - `--window-overlap <N>`

### 5.3 Resident Server (`tela serve [--port N] [flags]`)
- `GET /health`
- `POST /render`
- `POST /free` (immediately releases VRAM so user can switch back to ComfyUI)

---

## 6. Dual-Mode Operation (Real & Mock) & Backend API Contract

### 6.1 Dual-Mode Strategy
- **Real Mode**: Used when `tela.exe` exists at configured `telaPath` (default `bin/tela/tela.exe`) and `mode !== 'mock'`.
- **Mock Mode**: Automatically activates when `tela.exe` is missing (or when user toggles Mock Mode in settings).
  - Still scans **real** local models in `E:\ComfyUI-aki-v3\ComfyUI\models`.
  - `GET /api/doctor` returns realistic RTX 5060 Ti 16GB (`sm_120`) diagnostics with `engineMode: "mock"`.
  - `POST /api/jobs` simulates staged progress logs via SSE (`[init]`, `[text-encoder]`, `[dit-step 1/N]`, `[vae-decode]`, `[mux]`) and generates a real, playable `.mp4` (or `.png` for `H3-Image`) in `outputs/` using `ffmpeg` so the frontend player, filmstrip, and download flow work end-to-end.
  - `POST /api/vram/free` simulates VRAM release cleanly.

### 6.2 REST & SSE Endpoints
- `GET /api/health` → `{ ok, engineMode: 'real' | 'mock', telaAvailable, telaVersion, activeJobId, serveRunning }`
- `GET /api/doctor` → Runs `tela doctor --json` (or mock equivalent)
- `GET /api/config` & `PUT /api/config` → `{ modelsDir, outputsDir, telaPath, engineMode, servePort, defaultVramBudget }`
- `GET /api/models` → `{ checkpoints, textEncoders, videoVaes, audioVaes, imageVaes, loras, warnings }`
- `POST /api/uploads` → Multipart upload saved to `uploads/`, returns `{ id, filename, absPath, kind: 'image' | 'video' | 'audio', sizeBytes, url }`
- `POST /api/jobs` → Validates request, builds CLI args, starts job, returns `201 { job }`
- `GET /api/jobs` → Lists persisted jobs (newest first)
- `GET /api/jobs/:id/stream` → SSE stream (`event: log`, `event: progress`, `event: status`, `event: done`, `event: error`)
- `POST /api/jobs/:id/cancel` → Kills child process & marks job cancelled
- `DELETE /api/jobs/:id` → Removes job record (and optionally output file)
- `GET /api/outputs/:filename` → Serves output video/image with HTTP Range support for video scrubbing
- `POST /api/vram/free` → Calls `tela serve` `POST /free` if running (or stops idle serve / simulates release in mock mode) and returns `{ ok, freedAt, message }`
- `GET /api/refmods` → Lists `.safetensors` assets in `data/refmods/`
- `POST /api/refmods` → Validates reference media and builds a RefMod (mock mode writes a minimal safetensors placeholder)
- `DELETE /api/refmods/:name` → Removes a named RefMod from `data/refmods/`

---

## 7. Coding & Verification Standards

- **Strict TypeScript** in both `server/` and `web/`. No `any` leaks on API boundaries.
- **Security**: Sanitize uploaded filenames and `:filename` route params against path traversal (`..`). Never shell-concatenate untrusted prompt strings—use `spawn(telaPath, args, { shell: false })` and `@promptFile` for prompts.
- **Required Tests (Vitest)**:
  - `server/tests/scanner.test.ts`: Whitelist filtering (includes `MiniMaxH3`/`Pika_H3`/`H3-IMAGE`, excludes `Krea2`/`Z-Image`/etc.) & recursive absolute path resolution.
  - `server/tests/tela-args.test.ts`: Frame alignment (`17k+5`), 32px grid validation, `FL2VA` vs `Ref2VA` mutual exclusion, `sm_120` guardrail rejection of `w4a4` & `vae-video-dec=int4`, `--lora` formatting & `--lora none`.
  - `web/tests/math.test.ts`: Aspect ratio + MP → 32px-aligned `WxH` and duration ↔ `17k + 5` frame alignment math.
- **Build Gate**: Both `npm test` (server & web), `tsc --noEmit`, and `vite build` must exit `0`.

## 8. Windows 整合包分发

后续制作、更新或验收 Los-TELA-WebUI 整合包时，先阅读并执行 [整合包分发方案](DISTRIBUTION.md)，按其中的依赖、隐私排除和全新环境验收清单检查发布包。
