const stages: Record<string, string> = {
  init: '加载模型', 'Loading model': '加载模型',
  'text-encoder': '编码提示词', 'Encoding prompt': '编码提示词',
  'Preparing diffusion': '准备扩散采样',
  'vae-decode': '解码输出', 'Decoding output': '解码输出',
  'Upscaling output': '正在超分放大',
  mux: '写入成片', 'Writing output': '写入成片',
  'Starting shot': '准备开始', 'Concatenating shots': '拼接最终视频',
};

export function localizeStage(stage: string, shot?: number, totalShots?: number): string {
  if (stage === 'Concatenating shots') return stages[stage];
  const windowStep = /^Window (\d+)\/(\d+) · Step (\d+)\/(\d+)$/.exec(stage);
  const singleStep = /^Step (\d+)\/(\d+)$/.exec(stage);
  const localized = windowStep
    ? `第 ${windowStep[1]}/${windowStep[2]} 窗 · 步骤 ${windowStep[3]}/${windowStep[4]}`
    : singleStep ? `步骤 ${singleStep[1]}/${singleStep[2]}` : stages[stage] ?? stage;
  return shot && totalShots && totalShots > 1 ? `镜头 ${shot}/${totalShots} · ${localized}` : localized;
}

const messages: Record<string, string> = {
  'Folder picker requires Windows': '浏览文件夹需要 Windows，可手动输入路径。',
  'Opening folders requires Windows': '打开文件夹需要 Windows。',
  'Invalid folder subdirectory': '无效的模型子目录。',
  'Models path must be a directory': '模型路径必须指向文件夹。',
  'Expected a directory inside the models root': '模型子目录必须位于模型根目录内。',
  'Model subdirectories must be directories inside the models root': '模型子目录必须位于模型根目录内。',
  'modelsDir must be an absolute path': '请输入模型文件夹的绝对路径。',
  'dir must be an absolute path': '请输入文件夹的绝对路径。',
  'telaPath must be an absolute path': '请输入 Tela 程序的绝对路径。',
  'servePort must be an integer between 1 and 65535': '服务端口必须是 1 至 65535 之间的整数。',
  'Invalid engineMode': '请选择有效的引擎模式。',
  'Invalid defaultVramBudget': '请选择有效的显存预算。',
  'residentEngine must be a boolean': '请选择是否启用常驻推理引擎。',
  'An upload file is required': '请选择要上传的文件。',
  'Unsupported upload media type': '不支持此文件格式。',
  'Upload file is empty': '上传的文件为空。',
  'Upload exceeds the file size limit': '文件超过上传大小限制（512 MB）。',
  'Request file too large': '文件超过上传大小限制（512 MB）。',
  'Invalid steps': '步数必须是大于或等于 1 的整数。',
  'Invalid cfg': 'CFG 必须是大于或等于 0 的数值。',
  'Invalid seed': 'Seed 必须是大于或等于 −1 的整数。',
  'Invalid windowFrames': '单窗帧数必须是非负整数。',
  'Invalid windowOverlap': '重叠帧数必须是非负整数。',
  'Invalid quant for sm_120': '请选择 sm_120 支持的 DiT 量化精度。',
  'Invalid reference media type': '请上传支持的参考素材格式。',
  'First and last frames are only supported in FL2VA': '首尾帧仅在 FL2VA 模式下可用。',
  'firstFrame must be an image': '首帧必须是图片。',
  'lastFrame must be an image': '尾帧必须是图片。',
  'Prompt is required': '请输入正向提示词。',
  'Width and height must be multiples of 32': '输出宽度和高度必须是 32 的倍数。',
  'H3-Image requires one frame': 'H3-Image 的帧数必须为 1。',
  'Video frames must follow 17k + 5': '视频帧数必须按 17k + 5 对齐。',
  'FL2VA requires firstFrame': '请为 FL2VA 添加首帧。',
  'Ref2VA requires a visual reference': '请为 Ref2VA 添加图片或视频参考素材。',
  'FL2VA cannot use visual references': 'FL2VA 只接受首尾帧图片。',
  'T2VA cannot use visual references': 'T2VA 不支持图片或视频参考素材。',
  'Cancel the job before deleting it': '请先取消生成，再删除历史记录。',
  'A render is active': '请等待当前任务结束后再释放显存。',
  'Render cancelled': '生成已取消。',
  'Server shutting down': '本地服务正在关闭。',
  'Invalid RefMod name': 'RefMod 名称仅支持英文字母、数字、下划线 _ 或短横线 -（最多 64 字符）。',
  'RefMod name already exists': '该 RefMod 名称已存在，请更换名称。',
  'RefMod not found': '未找到该 RefMod。',
  'RefMod description must use ASCII characters only': '描述仅支持英文 ASCII 字符，请改用英文或留空。',
  'RefMod requires at least one reference': '请至少添加一项参考素材。',
  'Only completed jobs can be upscaled': '只能对已完成的成片执行超分。',
  'Source output file is missing': '原成片文件不存在，无法超分。',
  'Knots must contain at least 2 numbers': '自定义 Sigma 至少需要 2 个数值（对应 1 步以上）。',
  'Knots must be numbers between 0 and 1': '自定义 Sigma 数值必须在 0 到 1 之间。',
  'Knots must be strictly decreasing and end with 0': '自定义 Sigma 必须严格递减且最后一个数值为 0。',
};

export function localizeError(error: unknown, fallback = '操作失败，请重试。'): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (Object.hasOwn(messages, message)) return messages[message];
  const refmodFailure = /^Tela refmod exited with [^:]+:\s*([\s\S]*)$/i.exec(message);
  if (refmodFailure) return `制作 RefMod 失败：${refmodFailure[1].trim() || '请查看服务日志。'}`;
  if (/^Folder picker failed/.test(message)) return '无法启动文件夹选择器，请手动输入路径。';
  if (/\b(?:EACCES|EPERM)\b/.test(message)) return '访问被拒绝，请检查目录权限。';
  if (/\bENOSPC\b/.test(message)) return '磁盘空间不足，请释放空间后重试。';
  return /^\p{Script=Han}/u.test(message) ? message : fallback;
}

export function localizeScanWarning(warning: string): string {
  const separator = warning.indexOf(': ');
  if (separator < 0) return localizeError(warning, '无法扫描模型目录。');
  const path = warning.slice(0, separator);
  const detail = warning.slice(separator + 2);
  const message = /\b(?:ENOENT|ENOTDIR)\b/.test(detail)
    ? '目录不存在或路径无效。' : localizeError(detail, '无法读取目录或模型文件。');
  return path + ' · ' + message;
}
