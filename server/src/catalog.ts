interface CatalogEntry {
  id: string;
  name: string;
  categoryLabel: string;
  sizeLabel: string;
  targetSubdir: string;
  filename: string;
  required: boolean;
  description: string;
  officialUrl: string;
  mirrorUrl: string;
}

function entry(
  model: Omit<CatalogEntry, 'officialUrl' | 'mirrorUrl'>,
  upstreamSubdir: string,
): CatalogEntry {
  const origin = 'https://huggingface.co/';
  const repository = upstreamSubdir === 'dit' ? 'sfumato-ai/MiniMax-H3-INT4' : 'Comfy-Org/MiniMax-H3';
  const officialUrl = `${origin}${repository}/resolve/main/${upstreamSubdir}/${model.filename}`;
  return { ...model, officialUrl, mirrorUrl: officialUrl.replace(origin, 'https://hf-mirror.com/') };
}

// Upstream file paths verified on 2026-12-06. Size labels follow the setup catalog.
export const modelCatalog: readonly CatalogEntry[] = [
  entry({
    id: 'ref2va-int8', name: 'MiniMax H3 Ref2VA INT8', categoryLabel: 'Checkpoint', sizeLabel: '19.53 GB',
    targetSubdir: 'diffusion_models/minimax_h3',
    filename: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
    required: true,
    description: 'Pruned INT8 checkpoint for reference-guided video and audio generation.',
  }, 'diffusion_models'),
  entry({
    id: 'fl2va-int8', name: 'MiniMax H3 FL2VA INT8', categoryLabel: 'Checkpoint', sizeLabel: '19.53 GB',
    targetSubdir: 'diffusion_models/minimax_h3',
    filename: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    required: false,
    description: 'Pruned INT8 checkpoint for first- and last-frame video generation.',
  }, 'diffusion_models'),
  entry({
    id: 'ref2va-int4', name: 'MiniMax H3 Ref2VA INT4', categoryLabel: 'Checkpoint', sizeLabel: '10.97 GB',
    targetSubdir: 'diffusion_models/minimax_h3',
    filename: 'minimax-h3-ref2va-int4.safetensors',
    required: false,
    description: 'Sfumato’s smaller Ref2VA checkpoint for Tela’s dit=w4a8 mode.',
  }, 'dit'),
  entry({
    id: 'qwen3vl-int8', name: 'Qwen3-VL 32B INT8', categoryLabel: 'Text encoder', sizeLabel: '25.28 GB',
    targetSubdir: 'text_encoders',
    filename: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
    required: true,
    description: 'Encodes prompts for MiniMax H3.',
  }, 'text_encoders'),
  entry({
    id: 'video-vae-int8', name: 'MiniMax H3 Video VAE INT8', categoryLabel: 'Video VAE', sizeLabel: '2.62 GB',
    targetSubdir: 'vae/minimax',
    filename: 'minimax_h3_video_vae_int8_convrot.safetensors',
    required: true,
    description: 'Encodes and decodes video latents for MiniMax H3.',
  }, 'vae'),
  entry({
    id: 'audio-vae-fp32', name: 'MiniMax H3 Audio VAE FP32', categoryLabel: 'Audio VAE', sizeLabel: '0.56 GB',
    targetSubdir: 'vae/minimax',
    filename: 'minimax_h3_audio_vae_fp32.safetensors',
    required: true,
    description: 'Encodes and decodes audio latents for MiniMax H3.',
  }, 'vae'),
  entry({
    id: 'pika-flex-ref2va', name: 'Pika H3 Flex Ref2VA BF16', categoryLabel: 'LoRA', sizeLabel: '1.82 GB',
    targetSubdir: 'loras/Pika_H3',
    filename: 'pika_h3_flex_ref2va_v1_bf16.safetensors',
    required: false,
    description: 'Pika H3 Flex adapter for Ref2VA.',
  }, 'loras'),
  entry({
    id: 'h3-image-int4', name: 'MiniMax H3 Image INT4', categoryLabel: 'Checkpoint', sizeLabel: '10.98 GB',
    targetSubdir: 'diffusion_models/H3-IMAGE',
    filename: 'minimax-h3-image-int4.safetensors',
    required: false,
    description: 'Sfumato’s checkpoint for still-image generation in Tela’s dit=w4a8 mode.',
  }, 'dit'),
];
