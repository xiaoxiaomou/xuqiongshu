const $ = (id) => document.getElementById(id);

const PRESETS = [
  ['DeepSeek', 'deepseek', 'https://api.deepseek.com/v1', 'deepseek-flash'],
  ['自定义', 'openai', ''],
  ['OpenAI', 'openai', 'https://api.openai.com/v1'],
  ['Anthropic (Claude)', 'anthropic', 'https://api.anthropic.com', 'claude-opus-5-5'],
  ['通义千问', 'openai', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['Kimi', 'openai', 'https://api.moonshot.cn/v1'],
  ['智谱 GLM', 'openai', 'https://open.bigmodel.cn/api/paas/v4'],
  ['Gemini', 'openai', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['OpenRouter', 'openai', 'https://openrouter.ai/api/v1'],
  ['Ollama（本地）', 'openai', 'http://localhost:11434/v1'],
];
// 先提供常见模型。需要服务商的完整列表时，点「获取列表」。
const KNOWN_MODELS = {
  // DeepSeek 2026-07-24 起停用了 deepseek-chat / deepseek-reasoner；现在是 Flash（日常）和 V4 Pro（更强）
  'https://api.deepseek.com/v1': ['deepseek-flash', 'deepseek-v4-pro'],
  'https://api.anthropic.com': ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  // 天翼 teleai（Xing-Video2.1 是视频生成模型，不能聊天，不列入）
  'https://api-maas.teleai.com.cn/v1': ['telechat3-438b-a24b', 'xing4.1-preview', 'xing-vl2.0', 'xing4.0-29b-a4b', 'xing4.0-29b-intent'],
};

// 2026-12-09 实测延迟（真实长度 prompt，各 4 次取中位数）：telechat3 358ms｜preview 5.8s｜vl2.0 6.1s｜29b-a4b 24s｜29b-intent 26s
const MODEL_SPEED_NOTES = {
  'telechat3-438b-a24b': '快',
  'xing4.1-preview': '中',
  'xing-vl2.0': '中',
  'xing4.0-29b-a4b': '慢',
  'xing4.0-29b-intent': '慢',
};
const CUSTOM = 1;
const MANUAL = '__manual__';

let request;
let notifyConfig = () => {};
let config = {};
let initialized = false;

function status(text, bad = false) {
  $('settingsStatus').textContent = text;
  $('settingsStatus').className = bad ? 'bad' : '';
}

function selectPrefPage(id, focus = false) {
  const tabs = [...document.querySelectorAll('.prefs-nav [role="tab"]')];
  for (const tab of tabs) {
    const selected = tab.dataset.page === id;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    const page = $(`page-${tab.dataset.page}`);
    if (page) page.hidden = !selected;
    if (selected && focus) tab.focus();
  }
  try { localStorage.setItem('prefsPage', id); } catch { /* remembering the page is optional */ }
}

function publish(next) {
  config = next || {};
  notifyConfig(config);
  return config;
}

function setModelOptions(models, current) {
  const list = current && !models.includes(current) ? [current, ...models] : models;
  $('modelSelect').replaceChildren(...list.map((model) => new Option(MODEL_SPEED_NOTES[model] ? `${model}（${MODEL_SPEED_NOTES[model]}）` : model, model)), new Option('手动输入…', MANUAL));
  $('modelSelect').value = current || (list.length ? list[0] : MANUAL);
  $('modelSelect').onchange();
}

function syncUrlField() {
  $('baseUrlField').hidden = Number($('preset').value) !== CUSTOM;
}

// 存过密钥、且地址没改时，留空就沿用
function savedKeyUsable() {
  return config.hasKey && $('baseUrl').value.trim() === config.baseUrl;
}
function showKeyState() {
  $('apiKey').placeholder = savedKeyUsable()
    ? (config.keyHint ? `已保存 ${config.keyHint}，留空则不变` : '已保存，留空则不变')
    : '没有密钥时可留空（如本机 Ollama）';
}

function showSource() {
  $('apiSourceNote').hidden = true;
}

function showOwnApi() {
  $('ownApiBox').hidden = !config.multi;
  if (!config.multi) return;
  $('ownApi').checked = !!config.own;
  $('ownApiHint').textContent = config.own
    ? '现在改的只是这个会话的 API，别的会话不受影响。取消勾选就回到大家共用的那套'
    : '现在改的是所有会话共用的默认 API：没有单独设置的会话都会跟着换';
}

function fillForm() {
  showOwnApi();
  $('apiStorageHint').textContent = '密钥以明文保存在本机 data 文件夹里，只会发送给你选择的服务商。';

  const own = true;
  const [, defaultFormat, defaultUrl, defaultModel] = PRESETS[0];
  $('format').value = own && config.baseUrl ? config.format : defaultFormat;
  $('baseUrl').value = own && config.baseUrl ? config.baseUrl : defaultUrl;
  setModelOptions(KNOWN_MODELS[$('baseUrl').value] || [], own && config.baseUrl ? config.model : defaultModel);
  $('apiKey').value = '';
  $('deepModel').value = own ? config.deepModel || '' : '';

  fillVision();
  fillPaint();
  fillSearch();

  const match = PRESETS.findIndex((preset) => preset[2] && preset[2] === $('baseUrl').value);
  $('preset').value = match >= 0 ? match : CUSTOM;
  syncUrlField();
  showKeyState();
  showSource();
  status('');
}

function fillVision() {
  const vision = config.vision || {};
  $('visionFormat').value = vision.format || 'openai';
  $('visionUrl').value = vision.baseUrl || '';
  $('visionModel').value = vision.model || '';
  $('visionKey').value = '';
  $('visionKey').placeholder = vision.hasKey
    ? (vision.keyHint ? `已保存 ${vision.keyHint}，留空则不变` : '已保存，留空则不变')
    : '没有密钥时可留空';
  $('visionBox').open = !!vision.baseUrl;
  $('visionStatus').textContent = vision.baseUrl ? '已设置' : '未设置，使用对话模型';
}

// ---------- 搜索 API（Tavily）：单独保存 ----------
function fillSearch() {
  const t = (config.search && config.search.tavily) || {};
  $('searchBox').hidden = t.show === false;
  if (t.show === false) return;
  $('tavilyKey').value = '';
  $('tavilyKey').placeholder = t.hasKey ? `已保存 ${t.keyHint || ''}，要换就填新的` : 'tvly-…';
  $('searchClear').hidden = !t.hasKey;
  $('searchBox').open = !!t.hasKey;
  $('searchStatus').textContent = t.hasKey ? '在用：Tavily（和免费的几家一起搜）' : '没有设置，只用免费的几家';
  // 管理员改的是全站共用的：危险黄标出来
  const box = $('searchBox');
  box.classList.toggle('admin-zone', !!t.siteWide);
  box.querySelector('summary .admin-tag')?.remove();
  box.querySelector('.admin-banner')?.remove();
  if (t.siteWide) {
    const tag = document.createElement('span');
    tag.className = 'admin-tag';
    tag.textContent = '管理员';
    box.querySelector('summary').append(tag);
    const banner = document.createElement('div');
    banner.className = 'admin-banner';
    const b = document.createElement('b');
    b.textContent = '管理员功能';
    banner.append(b, document.createTextNode('这里填的 Key 全站所有用户共用，搜索费用记在这个 Key 上。'));
    box.querySelector('summary').after(banner);
  }
  // 改不了的（管理员统一设的，或写在服务器环境变量里）：只看状态
  const canEdit = t.canEdit !== false;
  $('tavilyKeyLabel').hidden = !canEdit;
  $('searchButtons').hidden = !canEdit;
  if (!canEdit) {
    const who = t.fromEnv ? '写在服务器的环境变量 TAVILY_API_KEY 里' : '这里不能改';
    $('searchStatus').textContent = `${t.hasKey ? '在用：Tavily（和免费的几家一起搜）' : '没有设置，只用免费的几家'}。${who}`;
  }
}
async function saveSearch(clear = false) {
  const key = $('tavilyKey').value.trim();
  if (!clear && !key) { $('searchStatus').textContent = '先填 Tavily 的 API Key'; return; }
  $('searchStatus').textContent = clear ? '正在清除…' : '正在用这个 Key 搜一次试试…';
  $('searchSave').disabled = true;
  $('searchClear').disabled = true;
  try {
    publish(await request('/api/config/search', clear ? { clear: true } : { tavily: key }));
    fillSearch();
    $('searchStatus').textContent = clear ? '已清除，它只用免费的几家搜索' : '测试通过，已保存。它上网搜索时会用上 Tavily';
  } catch (error) {
    $('searchStatus').textContent = error.message;
  }
  $('searchSave').disabled = false;
  $('searchClear').disabled = false;
}

// ---------- 画图 API：单独保存，不影响上面的对话模型 ----------
const PAINT_PRESETS = [
  ['自定义', '', ''],
  ['OpenAI', 'https://api.openai.com/v1', 'gpt-image-1'],
  ['硅基流动', 'https://api.siliconflow.cn/v1', 'Kwai-Kolors/Kolors'],
  ['智谱', 'https://open.bigmodel.cn/api/paas/v4', 'cogview-4'],
];
function fillPaint() {
  const paint = config.paint || {};
  $('paintUrl').value = paint.baseUrl || '';
  $('paintModel').value = paint.model || '';
  $('paintSize').value = paint.size || '';
  $('paintKey').value = '';
  $('paintKey').placeholder = paint.hasKey ? `已保存 ${paint.keyHint || ''}，留空则不变` : '';
  const match = PAINT_PRESETS.findIndex((p) => p[1] && p[1] === paint.baseUrl);
  $('paintPreset').value = String(match >= 0 ? match : 0);
  $('paintBox').open = !!paint.baseUrl;
  $('paintStatus').textContent = paint.baseUrl ? `在用：${paint.model}` : '没有设置';
}
async function savePaint() {
  const url = $('paintUrl').value.trim();
  $('paintStatus').textContent = url ? '正在画一张小图试试…（可能要几十秒）' : '正在保存…';
  $('paintSave').disabled = true;
  try {
    publish(await request('/api/config/paint', {
      baseUrl: url,
      apiKey: $('paintKey').value.trim(),
      model: $('paintModel').value.trim(),
      size: $('paintSize').value.trim(),
      test: !!url,
    }));
    fillPaint();
    $('paintStatus').textContent = url ? '试画成功，已保存。它现在可以用 AI 画图了' : '已清除，它不再用 AI 画图';
  } catch (error) {
    $('paintStatus').textContent = error.message;
  }
  $('paintSave').disabled = false;
}

async function loadConfig() {
  publish(await request('/api/config'));
  fillForm();
}

const formBody = () => ({
  format: $('format').value,
  baseUrl: $('baseUrl').value.trim(),
  apiKey: $('apiKey').value.trim(),
  model: $('model').value.trim(),
  deepModel: $('deepModel').value.trim(),
});

// 先用表单里的这套试一句，通了服务器才保存
async function saveSettings() {
  publish(await request('/api/config', { ...formBody(), test: true }));
  $('apiKey').value = '';
  showKeyState();
  showSource();
}

async function saveVision(event) {
  event.preventDefault();
  $('visionSave').disabled = true;
  try {
    publish(await request('/api/config/vision', {
      format: $('visionFormat').value,
      baseUrl: $('visionUrl').value.trim(),
      apiKey: $('visionKey').value.trim(),
      model: $('visionModel').value.trim(),
    }));
    fillVision();
    $('visionBox').open = true;
    $('visionStatus').textContent = '已保存';
  } catch (error) {
    $('visionStatus').textContent = error.message;
  } finally {
    $('visionSave').disabled = false;
  }
}

export async function openApiTab() {
  if (!initialized) throw new Error('API settings are not initialized');
  selectPrefPage('api');
  if (!$('prefs').open) $('prefs').showModal();
  status('正在读取…');
  try {
    await loadConfig();
  } catch (error) {
    status(error.message, true);
  }
}

export function initApiSettings({ api, onConfig = () => {} }) {
  request = api;
  notifyConfig = onConfig;
  if (initialized) return;
  initialized = true;

  PRESETS.forEach(([name], index) => $('preset').add(new Option(name, index)));
  $('preset').onchange = () => {
    const [, format, url, model] = PRESETS[$('preset').value];
    $('format').value = format;
    $('baseUrl').value = url;
    setModelOptions(KNOWN_MODELS[url] || [], model || '');
    $('apiKey').value = '';
    syncUrlField();
    showKeyState();
    status('');
  };
  $('modelSelect').onchange = () => {
    const manual = $('modelSelect').value === MANUAL;
    $('model').hidden = !manual;
    $('model').value = manual ? '' : $('modelSelect').value;
    if (manual && $('prefs').open && !$('page-api').hidden) $('model').focus();
  };
  $('format').onchange = () => {
    const current = Number($('preset').value);
    const format = $('format').value;
    // Responses 是 OpenAI 兼容服务商的另一种接口：同一家、同一个地址，不用换服务商
    if (current === CUSTOM || PRESETS[current][1] === format || (format === 'responses' && PRESETS[current][1] === 'openai')) return;
    const next = PRESETS.findIndex((preset) => preset[1] === format);
    if (next < 0) { $('preset').value = CUSTOM; syncUrlField(); return; }
    $('preset').value = next;
    $('preset').onchange();
  };
  $('baseUrl').oninput = showKeyState;
  PAINT_PRESETS.forEach(([name], index) => $('paintPreset').add(new Option(name, index)));
  $('paintPreset').onchange = () => {
    const [, url, model] = PAINT_PRESETS[$('paintPreset').value];
    if (!url) return;
    $('paintUrl').value = url;
    $('paintModel').value = model;
    $('paintKey').value = '';
  };
  $('paintForm').onsubmit = (event) => { event.preventDefault(); savePaint(); };
  $('searchForm').onsubmit = (event) => { event.preventDefault(); saveSearch(); };
  $('visionForm').onsubmit = saveVision;
  $('searchClear').onclick = () => saveSearch(true);

  const tabs = [...document.querySelectorAll('.prefs-nav [role="tab"]')];
  for (const tab of tabs) {
    tab.onclick = () => {
      if (tab.dataset.page === 'api') openApiTab();
      else selectPrefPage(tab.dataset.page);
    };
    tab.onkeydown = (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const index = (tabs.indexOf(tab) + step + tabs.length) % tabs.length;
      const next = tabs[index];
      if (next.dataset.page === 'api') openApiTab().then(() => next.focus());
      else selectPrefPage(next.dataset.page, true);
    };
  }
  try {
    const last = localStorage.getItem('prefsPage');
    if (last && tabs.some((tab) => tab.dataset.page === last)) {
      selectPrefPage(last);
      if (last === 'api') loadConfig().catch((error) => status(error.message, true));
    }
  } catch { /* start on the first page */ }

  $('ownApi').onchange = async () => {
    try {
      publish(await request('/api/config/own', { own: $('ownApi').checked }));
      fillForm();
    } catch (error) {
      status(error.message, true);
      $('ownApi').checked = !!config.own;
    }
  };
  $('settingsForm').onsubmit = async (event) => {
    event.preventDefault();
    if (!$('baseUrl').value.trim() || !$('model').value.trim()) {
      status('请填写接口地址和模型', true);
      return;
    }
    status('正在测试…');
    $('saveTest').disabled = true;
    try {
      await saveSettings();
      status('连接成功，已保存');
    } catch (error) { status(error.message, true); }
    finally { $('saveTest').disabled = false; }
  };
  $('fetchModels').onclick = async () => {
    const body = formBody();
    if (!body.baseUrl) {
      status('请先填写接口地址', true);
      return;
    }
    status('正在获取…');
    $('fetchModels').disabled = true;
    try {
      const { models } = await request('/api/models', body);
      if ($('baseUrl').value.trim() !== body.baseUrl || $('format').value !== body.format) return;
      setModelOptions(models, $('model').value.trim());
      status(`找到 ${models.length} 个模型，请在下拉框中选择`);
    } catch (error) { status(error.message, true); }
    finally { $('fetchModels').disabled = false; }
  };
}
