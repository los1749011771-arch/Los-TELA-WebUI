# DESIGN.md — Obsidian Darkroom (DaVinci Resolve × Linear)

> **Authority**: Mandatory visual & interaction contract for `web/`.  
> **Companion Skills**: Read `.agents/skills/impeccable/SKILL.md` and `.agents/skills/web-design-guidelines/SKILL.md` before implementing UI components.

---

## 1. Visual Thesis & Signature Element

- **Visual Thesis**: A precision darkroom video console modeled after DaVinci Resolve and Linear—matte obsidian surfaces, 1px cold-gray structural hairlines, tabular numeric telemetry, and surgical emerald accents.
- **Signature Element**: **Live Telemetry & Alignment Readout** — frame counts snap to the `17k + 5` MiniMax-H3 cadence and resolutions snap to the `32px` grid in real time (`tabular-nums`), paired with a live copyable `tela render` command bar.

---

## 2. Anti-"AI Slop" Red Lines

1. **NO** purple/blue gradients or ambient radial glows anywhere in the app.
2. **NO** glassmorphism (`backdrop-filter: blur`) or translucent floating cards.
3. **NO** wrapping every section in large rounded cards (`border-radius >= 12px` is forbidden on panels).
4. **NO** neon box-shadow borders or animated pulsing borders.
5. **NO** decorative fake gauges, sparklines, or invented metrics (e.g., no fake GPU temperature or fake FPS counters unless returned by `doctor`/process).

---

## 3. Color Tokens (CSS Custom Properties)

Define in `web/src/styles/tokens.css`:

```css
:root {
  /* Surfaces */
  --bg-canvas: #0B0C0F;
  --bg-panel: #12141A;
  --bg-surface: #181B22;
  --bg-surface-hover: #1F232D;
  --bg-inset: #0E1015;

  /* Borders */
  --border-subtle: #262A34;
  --border-strong: #343A48;
  --border-focus: #2EE6A6;

  /* Typography */
  --text-primary: #ECEEF2;
  --text-secondary: #8E95A5;
  --text-muted: #5E6575;
  --text-inverse: #071A13;

  /* Semantic Accents (Restrained) */
  --accent-primary: #2EE6A6;       /* Tela emerald: Primary CTA, active mode, progress bar */
  --accent-primary-hover: #24CC92;
  --accent-primary-dim: rgba(46, 230, 166, 0.12);
  --accent-warning: #F59E0B;       /* VRAM release & sm_120 caution */
  --accent-warning-dim: rgba(245, 158, 11, 0.12);
  --accent-danger: #EF4444;        /* Cancel render / validation error */
  --accent-danger-dim: rgba(239, 68, 68, 0.12);

  /* Radii & Spacing */
  --radius-sm: 4px;                /* Inputs, buttons, badges */
  --radius-md: 6px;                /* Dropzones, modals, log box */
  --font-sans: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
  --font-mono: "JetBrains Mono", "Cascadia Code", Consolas, monospace;
}
```

---

## 4. Typography & Numeric Discipline

- **Micro-labels** (section headers, field labels): `11px`, weight `600`, uppercase, `letter-spacing: 0.06em`, `--text-secondary`.
- **Workbench Controls** (selects, inputs, buttons): `13px`, weight `500`, `--text-primary`.
- **Prompts** (positive/negative textareas): `14px`, line-height `1.5`, `--text-primary`.
- **Panel Titles**: `14px–15px`, weight `600`, `--text-primary`.
- **Mandatory `tabular-nums`**: Apply `font-variant-numeric: tabular-nums` and `--font-mono` (or tabular sans) to ALL frame counts, durations, MP values, `WxH` dimensions, LoRA weights, steps, CFG, Seed, and log timestamps.

---

## 5. Spatial Architecture: Top Utility Bar + 3-Column Workbench

### 5.1 Top Utility Bar (`height: 44px`, `border-bottom: 1px solid var(--border-subtle)`)
- **Left**: `TELA // H3` brand mark + Engine Mode pill (`REAL` in `--accent-primary` or `MOCK` in `--accent-warning`).
- **Center/Right**: Hardware & Doctor status indicator (`RTX 5060 Ti · sm_120` or doctor warning), Settings button (`modelsDir`, `telaPath`, `engineMode`), and a clear amber-outlined **`Release VRAM`** button (`POST /api/vram/free`).

### 5.2 Three-Column Desktop Grid (`>= 1280px`)
Separated by crisp `1px solid var(--border-subtle)` vertical hairlines (no floating card gaps):

1. **Left Rail (`300px` fixed, scrollable)**: *Models & Weights*
   - **DiT Checkpoint** `<select>` (grouped or tagged by `minimax_h3` / `H3-IMAGE`).
   - **Text Encoder**, **Video VAE**, **Audio VAE**, **Image VAE** (smart defaults pre-selected from scanned assets).
   - **LoRA Stack**: Searchable/compact checklist of H3-whitelisted LoRAs only; each enabled LoRA reveals an inline `0.00–2.00` strength slider + `fold | branch | ref` mode segmented toggle.
   - **Collapsible `Advanced Acceleration & VRAM`**:
     - Quantization (`auto | nvfp4 | nvfp4a8 | w4a8 | int8` — **`w4a4` and `vae-video-dec=int4` MUST NOT appear**).
     - VRAM Budget (`16gb` default, `12gb` fallback, `auto`, `8gb`, `24gb`).
     - Spark (`on/off`), Step Cache (`off | reuse | tea | taylor`), MultiDiffusion Window (`window-frames`, `window-overlap`).

2. **Center Control (`minmax(420px, 1fr)`, scrollable with sticky footer)**: *Composition & Parameters*
   - **4-Mode Segmented Switcher** at top: `T2VA` | `FL2VA` | `Ref2VA` | `H3-Image`.
   - **Mode-Aware Media Slots**:
     - `T2VA`: Hidden (optional external audio selector).
     - `FL2VA`: Dual compact dropzones (`First Frame` required, `Last Frame` optional).
     - `Ref2VA`: Multi-file reference dropzone (images / videos / audio with preview chips & remove button).
     - `H3-Image`: Optional reference image slot.
   - **Prompt Editors**: Positive prompt (`textarea` with character count) + collapsible/compact Negative prompt.
   - **Video/Image Grid Parameters**:
     - Aspect Ratio (`16:9`, `9:16`, `1:1`, `21:9`) + Megapixels (`0.5 MP`, `0.75 MP`, `1.0 MP`, `1.5 MP`) → live `WxH` readout snapped to `32px` multiples.
     - Duration / Frames (disabled/locked to `1 frame` in `H3-Image`; in video modes, slider/stepper snapping to `17k + 5` with live seconds readout at 24fps/25fps).
     - Sampler (all nine `tela v0.5.8` options; `lcm` default), Steps, CFG, Seed (`-1` random + dice button), Audio Mode (`generate | forced | none | custom`).
   - **Sticky Action Bar**: Primary `#2EE6A6` **`Render`** button (or **`Cancel`** in `--accent-danger` while running) + expandable one-line CLI command preview.

3. **Right Monitor (`minmax(420px, 1.15fr)`, flex column)**: *Stage, Logs & Filmstrip*
   - **Monitor Stage** (flex-1, `#08090C` matte darkroom well):
     - *Empty*: Crisp crosshair/aspect frame guide with "Ready to render".
     - *Rendering*: Progress bar (`--accent-primary`), current step/stage label, elapsed timer.
     - *Complete*: Native HTML5 `<video controls loop>` or `<img>` with resolution/duration/seed metadata strip + Download button.
     - *Error*: Clear `--accent-danger` banner with stderr summary.
   - **Live SSE Log Drawer** (collapsible, default open during render, monospace `12px`, auto-scroll with pause-on-hover).
   - **Filmstrip History Rail** (bottom `88px` strip): Horizontal thumbnails/cards of past outputs; click to load into Monitor Stage, delete button on hover/focus.

### 5.3 Responsive Breakpoints
- `900px – 1279px`: Left Rail collapses into a toggleable drawer or top-tabbed panel; Center + Right stay side-by-side.
- `< 900px`: Single-column vertical stack (Monitor Stage pinned or easily reachable, Controls below).

---

## 6. Accessibility & Interaction Floor

- `:focus-visible` `2px solid var(--border-focus)` outline on all interactive elements.
- Every icon-only button has an `aria-label`; status & progress updates use `aria-live="polite"`.
- Honor `@media (prefers-reduced-motion: reduce)`.
- Set `color-scheme: dark` on `:root` so native scrollbars, `<select>`, and `<video>` controls render cleanly in dark mode.
