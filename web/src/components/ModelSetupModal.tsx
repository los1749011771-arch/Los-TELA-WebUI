import { useId, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, FolderOpen } from 'lucide-react';
import { api, errorMessage, type Config, type ModelCatalog, type ScannedModels } from '../api/client';
import { clearFieldError, localizeInvalidField, Modal, Segments } from './controls';
import { modelFields } from './ModelRail';

const tabs = ['共享已有 ComfyUI 模型', '无 ComfyUI · 独立目录与下载向导'] as const;
const downloadSources = ['mirror', 'official'] as const;
const roles: Record<string, string> = {
  Checkpoint: 'DiT 底模', 'Text encoder': '文本编码器', 'Video VAE': '视频 VAE',
  'Audio VAE': '音频 VAE', 'Image VAE': '图像 VAE', LoRA: 'H3 LoRA',
};

export function ModelSetupModal({ config, models, standaloneDir, onClose, onPathChanged, onModelsScanned, onStandaloneInitialized }: {
  config: Config;
  models?: ScannedModels;
  standaloneDir?: string;
  onClose: () => void;
  onPathChanged: (config: Config, models?: ScannedModels) => void;
  onModelsScanned: (models: ScannedModels) => void;
  onStandaloneInitialized: (dir: string) => void;
}) {
  const [tab, setTab] = useState(0);
  const [path, setPath] = useState(config.modelsDir);
  const [source, setSource] = useState<(typeof downloadSources)[number]>('mirror');
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const tabId = useId();
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const items = catalog?.modelsDir === config.modelsDir ? catalog.items : undefined;
  const standalone = standaloneDir === config.modelsDir;
  const counts = [...modelFields.map(([, key, label]) => ({ key, label })), { key: 'loras', label: 'H3 LoRA' }] as const;

  async function run(pending: string, action: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(pending);
    setError('');
    setNotice('');
    try { await action(); }
    catch (error) { setError(errorMessage(error, fallback)); }
    finally { setBusy(''); }
  }

  function selectTab(index: number) {
    if (busy) return;
    if (index !== tab) {
      setError('');
      setNotice('');
      setTab(index);
    }
    if (index === 1 && !items) {
      void run('正在加载下载清单…', async () => setCatalog(await api.modelCatalog()), '无法加载下载清单，请重新扫描。');
    }
  }

  function savePath(event: FormEvent) {
    event.preventDefault();
    if (!path.trim()) {
      setError('请输入模型文件夹的绝对路径。');
      return;
    }
    void run('正在保存并扫描模型…', async () => {
      const saved = await api.saveConfig({ modelsDir: path.trim() });
      if (saved.modelsDir !== config.modelsDir) onPathChanged(saved);
      setPath(saved.modelsDir);
      setCatalog(undefined);
      onModelsScanned(await api.models());
      setNotice('模型路径已保存，扫描已完成。');
    }, '保存或扫描失败，请检查路径后重试。');
  }

  function initialize() {
    void run('正在初始化独立目录…', async () => {
      const setup = await api.initModelsDir();
      setPath(setup.config.modelsDir);
      onStandaloneInitialized(setup.config.modelsDir);
      onPathChanged(setup.config, setup.models);
      setCatalog(await api.modelCatalog());
      setNotice('已切换到独立模型目录。');
    }, '初始化目录或加载清单失败，请检查目录权限或重新扫描。');
  }

  function rescan() {
    void run('正在重新扫描…', async () => {
      const [scanned, nextCatalog] = await Promise.all([api.models(), api.modelCatalog()]);
      onModelsScanned(scanned);
      setCatalog(nextCatalog);
      setNotice('扫描已完成。');
    }, '无法扫描模型，请重试。');
  }

  function openFolder(subdir?: string) {
    void run('正在打开文件夹…', async () => {
      await api.openFolder('models', subdir);
    }, '无法打开文件夹，请检查目录权限。');
  }

  return <Modal title="模型路径与下载向导" className="model-setup-dialog" busy={Boolean(busy)}
    onClose={() => { if (!busy) onClose(); }}>
    <div className="dialog-body stack">
      <div className="setup-tabs" role="tablist" aria-label="模型设置方式">
        {tabs.map((label, index) => <button key={label} type="button" role="tab" id={`${tabId}-tab-${index}`}
          ref={element => { tabButtons.current[index] = element; }} aria-selected={tab === index}
          aria-controls={`${tabId}-panel-${index}`} aria-disabled={Boolean(busy) && tab !== index} tabIndex={tab === index ? 0 : -1}
          onClick={() => selectTab(index)} onKeyDown={event => {
            if (busy || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
            selectTab(next);
            tabButtons.current[next]?.focus();
          }}>{label}</button>)}
      </div>
      <div className="setup-feedback" role="status">{busy || notice}</div>
      {error && <p className="banner error" role="alert">{error}</p>}
      <section className="stack" role="tabpanel" hidden={tab !== 0} tabIndex={0}
        id={`${tabId}-panel-0`} aria-labelledby={`${tabId}-tab-0`}>
        <p className="muted">只读共享：仅读取模型路径，绝不挪动、重命名或修改 ComfyUI 原目录文件。</p>
        <form className="stack" autoComplete="off" onSubmit={savePath}
          onInvalidCapture={localizeInvalidField} onInput={clearFieldError}>
          <div className="setup-path-input">
            <label className="field"><span className="label">模型文件夹路径</span>
              <input name="modelsDir" value={path} required spellCheck={false} disabled={Boolean(busy)}
                onChange={event => setPath(event.target.value)} />
            </label>
            <button type="button" disabled={Boolean(busy)} onClick={() => void run('正在等待选择文件夹…', async () => {
              const result = await api.pickFolder();
              if (!result.cancelled) setPath(result.path);
            }, '无法浏览文件夹，可手动输入路径。')}><FolderOpen aria-hidden="true" />浏览文件夹</button>
          </div>
          <div className="setup-actions">
            <button className="primary" disabled={Boolean(busy)}>保存并重新扫描</button>
            <button type="button" disabled={Boolean(busy)} onClick={() => openFolder()}>打开当前目录</button>
          </div>
        </form>
        <div className="stack">
          <h3>当前目录扫描结果</h3>
          <p className="setup-current mono" translate="no">{config.modelsDir}</p>
          {models ? <dl className="setup-counts">
            {counts.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd className="mono">{models[key].length}</dd></div>)}
          </dl> : <p className="muted">暂无扫描结果。</p>}
        </div>
      </section>
      <section className="stack" role="tabpanel" hidden={tab !== 1} tabIndex={0}
        id={`${tabId}-panel-1`} aria-labelledby={`${tabId}-tab-1`}>
        <div className="setup-actions">
          <button type="button" className={standalone ? undefined : 'primary'} disabled={Boolean(busy)} onClick={initialize}>
            一键初始化独立目录 (models/)
          </button>
          <button type="button" disabled={Boolean(busy)} onClick={rescan}>重新扫描</button>
        </div>
        <p className="muted">{standalone ? '下载后，将文件保存到清单指定的子目录，再重新扫描。' : '先初始化独立目录，再将下载的文件放入对应子目录。'}</p>
        <p className="setup-current"><span className="muted">当前模型目录</span> <code translate="no">{config.modelsDir}</code></p>
        <Segments label="下载来源" value={source} options={downloadSources} onChange={setSource}
          labels={{ mirror: '国内镜像 (hf-mirror)', official: 'Hugging Face 官方' }} />
        {items?.length ? <ul className="setup-catalog" aria-label="模型下载清单">
          {items.map(item => <li key={item.id} className="setup-catalog-row">
            <div className="setup-item-info">
              <h3 translate="no">{item.name}</h3>
              <p className="setup-item-meta muted">
                <span>{roles[item.categoryLabel] ?? '模型'} · {item.required ? '基础' : '可选'}</span>
                <span className="mono">{item.sizeLabel}</span>
                <span className={`tag ${item.installed ? 'real' : 'mock'}`}>{item.installed ? '已就绪' : '缺失'}</span>
              </p>
              <code className="setup-target" translate="no">{item.targetSubdir}</code>
            </div>
            <div className="setup-actions">
              <a className="button small" href={source === 'mirror' ? item.mirrorUrl : item.officialUrl}
                target="_blank" rel="noreferrer" aria-label={`在浏览器下载 ${item.name}（新标签页）`}>
                <ExternalLink aria-hidden="true" />浏览器下载
              </a>
              <button type="button" className="small" disabled={!standalone || Boolean(busy)}
                aria-label={`打开 ${item.name} 的存放目录`}
                title={standalone ? undefined : '请先初始化独立目录'}
                onClick={() => openFolder(item.targetSubdir)}>打开存放目录</button>
            </div>
          </li>)}
        </ul> : !busy && <p className="muted">{items ? '下载清单为空。' : '暂无下载清单，请重新扫描。'}</p>}
      </section>
    </div>
  </Modal>;
}
