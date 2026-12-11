// 编程后端：把它写好的任务交给"会编程的后端"去做——本机编码 CLI（claude / pi / codex）
// 或你配好的模型接口（api：DeepSeek 等，直接用对话里配的模型 + 受限文件工具自己写代码）。
// 它自己仍是那个"想清楚要做什么"的角色：读代码、定位问题、写清任务、验收结果——动手交给后端。
// 安全三闸：
//   1. 目录闸：任务只在绑定的项目目录里跑（XQS_PROJECTS_DIR 或设置里填），路径出不去；
//   2. 命令闸：CLI 后端按白名单收工具（claude 禁 Bash、pi 只留 read/edit/write、codex workspace-write）；
//      api 后端只给三个受限文件工具（读/改/写），没有 shell、没有联网；
//   3. 审批闸：任务先写成申请，用户在页面点同意才执行（同 selfcode 的提案制）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveBin } = require('./bin-resolve');

const CLI_BACKENDS = {
  claude: {
    name: 'Claude Code', kind: 'cli', bin: 'claude',
    // 任务文本走 stdin（execFile 的参数经 cmd.exe 会按代码页转码，中文必乱；stdin 是原始 UTF-8 字节）
    args: () => ['-p', '--output-format', 'json', '--allowedTools', 'Read,Edit,Write'],
    // claude 的 stdout 偶尔混进非 JSON 行（如 stdin 没给时的 Warning 行），逐行找第一个能解析且带 result 的
    pick: (raw) => {
      for (const t of String(raw).split('\n').map((l) => l.trim())) {
        if (!t.startsWith('{')) continue;
        try {
          const m = JSON.parse(t);
          if (m && typeof m.result === 'string') return m.result;
        } catch { /* 下一行 */ }
      }
      return '';
    },
  },
  pi: {
    name: 'pi', kind: 'cli', bin: 'pi',
    // 同 claude：任务走 stdin，参数里不带中文
    args: () => ['-p', '--mode', 'json', '--no-mcp', '--tools', 'read,edit,write'],
    pick: (raw) => {
      // pi 的 jsonl：最后一条 type=assistant 的 text
      const lines = String(raw).split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const m = JSON.parse(lines[i]);
          if (m.type === 'assistant' && m.message) {
            const parts = (m.message.content || []).filter((c) => c.type === 'text').map((c) => c.text);
            if (parts.length) return parts.join('\n');
          }
        } catch { /* 下一行 */ }
      }
      return '';
    },
  },
  codex: {
    name: 'Codex', kind: 'cli', bin: 'codex',
    // 同 claude：任务走 stdin，参数里不带中文
    args: () => ['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check'],
    pick: (raw) => String(raw).split('\n').filter((l) => {
        const t = l.trim();
        if (!t) return false;
        if (/^(exec|hook|tokens used|Succeeded|Failed)/.test(t)) return false;
        if (/^\d[\d,]*$/.test(t)) return false; // 末尾的 token 计数行
        if (t === 'codex') return false; // codex 的回答以这行开头
        return true;
      }).join('\n').trim(),
  },
};
const API_BACKEND = {
  name: '接口（API）', kind: 'api',
  // 用对话里配好的模型（DeepSeek 等）+ 三个受限文件工具自己写代码；走项目自己的 complete()
  tools: [
    {
      name: 'read_project_file',
      description: '读项目文件。file 是相对项目根目录的路径（如 src/agent.js）；from/lines 控制读哪一段（1 起，最多 200 行）。只返回存在的文件。',
      parameters: { type: 'object', properties: { file: { type: 'string' }, from: { type: 'number' }, lines: { type: 'number' } }, required: ['file'] },
    },
    {
      name: 'edit_project_file',
      description: '精确替换文件里的 old_text 为 new_text（old_text 必须与原文完全一致且只出现一次）。edits 是数组，可以一次改多处。改之前先 read_project_file 确认原文。',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          edits: {
            type: 'array',
            items: {
              type: 'object',
              properties: { old_text: { type: 'string' }, new_text: { type: 'string' } },
              required: ['old_text', 'new_text'],
            },
          },
        },
        required: ['file', 'edits'],
      },
    },
    {
      name: 'write_project_file',
      description: '整文件覆盖写（新建或全量重写）。write 前想清楚整个文件内容。',
      parameters: { type: 'object', properties: { file: { type: 'string' }, content: { type: 'string' } }, required: ['file', 'content'] },
    },
  ],
};

const MAX_TASK_CHARS = 4000;
const MAX_RESULT_CHARS = 12000;
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const API_ROUNDS = 15; // api 后端最多来回几轮工具调用
const MAX_EDIT_BYTES = 1024 * 1024; // 编辑器最多打开 1 MB（再大就不是"看一眼改一句"了）
const MAX_SAVE_BYTES = 2 * 1024 * 1024;

function createCoding({ root, data, onEvent = () => {}, complete = null, cfgOf = null } = {}) {
  const state = { backend: 'claude', projectsDir: '' };
  const proposals = []; // { id, backend, task, why, status: pending|running|done|rejected, result, at }
  const cfg = () => (cfgOf ? cfgOf() : null);

  function load() {
    try {
      const bag = JSON.parse(fs.readFileSync(path.join(data, 'coding.json'), 'utf8'));
      if (bag && typeof bag === 'object') {
        if (bag.backend === 'api' || CLI_BACKENDS[bag.backend]) state.backend = bag.backend;
        if (typeof bag.projectsDir === 'string') state.projectsDir = bag.projectsDir;
      }
    } catch { /* 没有就默认 */ }
  }
  function save() {
    try { fs.writeFileSync(path.join(data, 'coding.json'), JSON.stringify({ backend: state.backend, projectsDir: state.projectsDir })); } catch { /* 存不下就算了 */ }
  }
  // 任务历史：落在 data/coding-tasks.json，重启后还在。工作区/项目/全部三个范围才有真历史可看
  function loadTasks() {
    try {
      const arr = JSON.parse(fs.readFileSync(path.join(data, 'coding-tasks.json'), 'utf8'));
      if (!Array.isArray(arr)) return;
      for (const t of arr.slice(-200)) {
        if (!t || !t.id || !t.task) continue;
        const wasRunning = t.status === 'running';
        proposals.push({
          id: String(t.id),
          backend: String(t.backend || ''),
          task: String(t.task).slice(0, MAX_TASK_CHARS),
          why: String(t.why || '').slice(0, 300),
          status: wasRunning ? 'done' : ['pending', 'done', 'rejected'].includes(t.status) ? t.status : 'done',
          result: wasRunning ? '服务重启，这个任务没跑完' : String(t.result || '').slice(0, MAX_RESULT_CHARS),
          at: Number(t.at) || Date.now(),
          dir: String(t.dir || ''),
          project: String(t.project || ''),
        });
      }
    } catch { /* 没有历史就空着 */ }
  }
  function saveTasks() {
    try { fs.writeFileSync(path.join(data, 'coding-tasks.json'), JSON.stringify(proposals.slice(-200))); } catch { /* 存不下就算了 */ }
  }
  /** 工单属于哪个项目：从目录往上找 .git（工作树里 .git 是文件也算），找不到就是这个目录本身 */
  function projectOf(dir) {
    const start = path.resolve(dir);
    let d = start;
    for (;;) {
      try { if (fs.existsSync(path.join(d, '.git'))) return d; } catch { /* 继续往上找 */ }
      const up = path.dirname(d);
      if (up === d) return start;
      d = up;
    }
  }
  load();
  loadTasks();

  const checkDir = (d) => {
    const full = path.resolve(d);
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) throw new Error(`项目目录不存在：${d}`);
    return full;
  };
  const dirOf = () => {
    const d = state.projectsDir || process.env.XQS_PROJECTS_DIR || '';
    if (!d) throw new Error('还没绑项目目录：点编程面板右上角的「导入项目」（或设 XQS_PROJECTS_DIR 环境变量）');
    return checkDir(d);
  };
  /** 列工作区里的文件（一层）：只给相对路径，出不去；.git 不列，点开子目录再列下一层 */
  function files(rel = '') {
    const root = dirOf();
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    let full = root;
    if (clean) {
      if (clean.split('/').includes('..')) throw new Error(`路径不合法：${rel}`);
      full = path.resolve(root, clean);
      if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`路径出界了：${rel}`);
    }
    let stat;
    try { stat = fs.statSync(full); } catch { throw new Error(`目录不存在：${clean || '.'}`); }
    if (!stat.isDirectory()) throw new Error(`不是目录：${clean || '.'}`);
    let items = [];
    try { items = fs.readdirSync(full, { withFileTypes: true }); } catch (err) { throw new Error(`读不了这个目录：${err.message}`); }
    const entries = [];
    for (const d of items) {
      if (d.name === '.git') continue; // 版本库内部不列（.gitignore 这类文件照常列）
      const abs = path.join(full, d.name);
      let dir = false;
      try { dir = d.isDirectory() || (d.isSymbolicLink() && fs.statSync(abs).isDirectory()); } catch { continue; }
      let size;
      if (!dir) { try { size = fs.statSync(abs).size; } catch { /* 读不到大小就不显示 */ } }
      entries.push({ name: d.name, path: clean ? `${clean}/${d.name}` : d.name, dir, ...(dir ? {} : { size }) });
    }
    entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'zh') : a.dir ? -1 : 1));
    return entries.length > 500 ? { path: clean, entries: entries.slice(0, 500), cut: true } : { path: clean, entries };
  }

  /** 路径闸：只允许项目目录内的相对路径，出不去（base 默认当前工作区；工单执行时用提案自己的目录） */
  const safeFile = (rel, base) => {
    const root = path.resolve(base || dirOf());
    const p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!p || p.includes('\0')) throw new Error('路径不合法');
    if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) throw new Error(`只允许项目目录内的相对路径：${p}`);
    const full = path.resolve(root, p);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`路径出界了：${p}`);
    return { rel: p, full };
  };

  /** 编辑器读文件：只读工作区内的文本文件，返回内容、大小、mtime 与换行风格（保存时用来还原） */
  function readFile(rel) {
    const { rel: p, full } = safeFile(rel);
    let st;
    try { st = fs.statSync(full); } catch { throw new Error(`没有这个文件：${p}`); }
    if (!st.isFile()) throw new Error(`不是文件：${p}`);
    if (st.size > MAX_EDIT_BYTES) throw new Error(`文件太大（${Math.round(st.size / 1024)} KB），编辑器只开 1 MB 以内的`);
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) throw new Error(`二进制文件，不在编辑器里打开：${p}`);
    return {
      path: p, size: st.size, mtime: Math.round(st.mtimeMs),
      eol: buf.includes(Buffer.from('\r\n')) ? 'crlf' : 'lf',
      text: buf.toString('utf8').replace(/^\uFEFF/, ''),
    };
  }

  /** 编辑器存文件：只写工作区内已存在的文件；mtime 对不上说明磁盘上被别的程序改过，拒绝覆盖 */
  function writeFile(rel, text, baseMtime, eol) {
    const { rel: p, full } = safeFile(rel);
    let st;
    try { st = fs.statSync(full); } catch { throw new Error(`没有这个文件：${p}`); }
    if (!st.isFile()) throw new Error(`不是文件：${p}`);
    if (baseMtime !== undefined && baseMtime !== null && baseMtime !== ''
      && Math.round(st.mtimeMs) !== Math.round(Number(baseMtime))) {
      throw Object.assign(new Error(`文件在磁盘上被改过了，先重新打开再保存：${p}`), { status: 409 });
    }
    let out = String(text ?? '').replace(/\r\n/g, '\n');
    out = out.replace(/\n/g, eol === 'crlf' ? '\r\n' : '\n');
    if (Buffer.byteLength(out, 'utf8') > MAX_SAVE_BYTES) throw new Error('内容太大（超过 2 MB），不保存');
    fs.writeFileSync(full, out, 'utf8');
    const after = fs.statSync(full);
    return { path: p, size: after.size, mtime: Math.round(after.mtimeMs), eol: eol === 'crlf' ? 'crlf' : 'lf' };
  }

  const apiReady = () => {
    const c = cfg();
    return !!(complete && c && c.baseUrl && c.model);
  };

  /** 哪个后端可用（CLI 检查本机装了命令行；api 检查配好了模型） */
  function available() {
    const list = Object.entries(CLI_BACKENDS).map(([id, b]) => ({ id, name: b.name, kind: 'cli', bin: b.bin }));
    list.push({ id: 'api', name: API_BACKEND.name, kind: 'api', ready: apiReady() });
    return list;
  }

  function propose(backend, task, why = '') {
    if (backend !== 'api' && !CLI_BACKENDS[backend]) throw new Error(`没有这个后端：${backend}`);
    if (backend === 'api' && !apiReady()) throw new Error('接口后端不可用：对话的 API 设置里还没配好模型');
    const t = String(task || '').trim();
    if (!t) throw new Error('任务不能为空');
    if (t.length > MAX_TASK_CHARS) throw new Error(`任务太长了（最多 ${MAX_TASK_CHARS} 字）`);
    const dir = dirOf(); // 没绑目录就先说清楚；工单记住自己属于哪个工作区/项目
    const p = {
      id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      backend, task: t, why: String(why || '').slice(0, 300),
      status: 'pending', result: '', at: Date.now(),
      dir, project: projectOf(dir),
    };
    proposals.push(p);
    saveTasks();
    onEvent({ type: 'coding-proposal', proposal: p });
    return p;
  }

  /** CLI 后端：派给本机命令行（在工单自己的工作区里跑，不是"现在绑的目录"） */
  function runCli(backend, task, { signal, dir } = {}) {
    return new Promise((resolve) => {
      const b = CLI_BACKENDS[backend];
      const cwd = checkDir(dir || dirOf());
      const bin = resolveBin(b.bin);
      // Windows 上 .cmd/.bat 垫片不能直接 spawn（EINVAL）；shell:true 让 Node 借 cmd.exe 启动。
      // 但 Node 的 shell:true 只拼接不加引号，路径带空格（C:\Program Files\…）会被 cmd.exe 拆断——
      // 所以 shell 模式下自己拼命令字符串，路径引号化。
      // 任务文本不走参数（cmd.exe 会按代码页转码，中文必乱），走 stdin——原始 UTF-8 字节直进。
      const shell = /\.(cmd|bat)$/i.test(bin);
      // shell 模式下命令串要自己拼全：bin + 全部参数（Node 的 spawn 只拼接不加引号，路径带空格会被 cmd.exe 拆断）
      const argv = b.args(task).map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ');
      const child = spawn(shell ? `"${bin}" ${argv}` : bin, shell ? [] : b.args(task), { cwd, windowsHide: true, shell });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (err) => {
        if (signal && signal.aborted) return resolve({ ok: false, result: '停下了' });
        const why = String(err.message || err).slice(0, 300);
        resolve({ ok: false, result: `后端没跑成：${/ETIMEDOUT|ENOENT/.test(why) ? why : (why + (stderr ? `：${String(stderr).slice(0, 200)}` : ''))}` });
      });
      child.on('close', (code) => {
        if (signal && signal.aborted) return resolve({ ok: false, result: '停下了' });
        const raw = `${stdout}${stderr ? `\n${stderr}` : ''}`;
        const result = String(b.pick(raw) || '').trim();
        if (code !== 0 && !result) {
          return resolve({ ok: false, result: `后端没跑成（退出码 ${code}）：${String(stderr || stdout || '').slice(0, 300)}` });
        }
        resolve({ ok: !code || !!result, result: result || raw.slice(0, MAX_RESULT_CHARS) || '(没有输出)' });
      });
      child.stdin.on('error', () => { /* 后端不读 stdin 就忽略（不该发生） */ });
      child.stdin.end(`${task}\n`, 'utf8');
      if (signal) signal.addEventListener('abort', () => { try { child.kill(); } catch { /* 已经没了 */ } }, { once: true });
      setTimeout(() => { try { child.kill(); } catch { /* 已退出 */ } }, RUN_TIMEOUT_MS);
    });
  }

  /** api 后端：用对话配好的模型 + 受限文件工具，自己读、改、写，最多来回 API_ROUNDS 轮 */
  async function runApi(task, { signal, dir } = {}) {
    if (!apiReady()) return { ok: false, result: '接口后端不可用：对话的 API 设置里还没配好模型' };
    const base = checkDir(dir || dirOf());
    const messages = [
      { role: 'user', content: `项目任务（在项目目录里用工具完成，只改项目目录内的文件）：\n${task}` },
    ];
    const system = '你是编程后端：在绑定的项目目录里完成任务。用 read_project_file 看代码，用 edit_project_file / write_project_file 改文件，改完简单说做了什么。\n只读写项目目录内的相对路径；不要联网；不要跑命令；old_text 必须与文件原文完全一致且唯一。';
    for (let round = 0; round < API_ROUNDS; round++) {
      const res = await complete({ cfg: cfg(), system, messages, tools: API_BACKEND.tools, signal, purpose: 'coding' });
      const calls = (res.calls || []).filter((c) => !c.notOffered);
      if (!calls.length) return { ok: true, result: String(res.text || '').trim() };
      const results = [];
      for (const call of calls) {
        try {
          const args = call.args || {};
          if (call.name === 'read_project_file') {
            const { rel, full } = safeFile(args.file, base);
            if (!fs.existsSync(full)) throw new Error(`没有 ${rel}`);
            const text = fs.readFileSync(full, 'utf8');
            const from = Math.max(1, Number(args.from) || 1);
            const lines = text.split('\n');
            const slice = lines.slice(from - 1, from - 1 + Math.min(200, Number(args.lines) || 200))
              .map((l, i) => `${from + i}| ${l}`).join('\n');
            results.push({ name: call.name, ok: true, content: `${rel}（第 ${from} 行起）：\n${slice}` });
          } else if (call.name === 'edit_project_file') {
            const { rel, full } = safeFile(args.file, base);
            if (!fs.existsSync(full)) throw new Error(`没有 ${rel}`);
            let text = fs.readFileSync(full, 'utf8');
            for (const e of (args.edits || [])) {
              const n = text.split(e.old_text).length - 1;
              if (!n) throw new Error(`old_text 在 ${rel} 里没找到（或不是原文）`);
              if (n > 1) throw new Error(`old_text 在 ${rel} 里出现 ${n} 次，不唯一`);
              text = text.replace(e.old_text, e.new_text);
            }
            fs.writeFileSync(full, text);
            results.push({ name: call.name, ok: true, content: `已改 ${rel}` });
          } else if (call.name === 'write_project_file') {
            const { rel, full } = safeFile(args.file, base);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, String(args.content || ''));
            results.push({ name: call.name, ok: true, content: `已写 ${rel}` });
          } else {
            throw new Error(`没有这个工具：${call.name}`);
          }
        } catch (err) {
          results.push({ name: call.name, ok: false, content: `错误：${err.message}` });
        }
      }
      messages.push(res.assistant, { role: 'user', content: JSON.stringify({ tool_results: results.map((r) => ({ name: r.name, ok: r.ok, content: String(r.content).slice(0, 6000) })) }) });
    }
    return { ok: false, result: `来回 ${API_ROUNDS} 轮还没做完（任务可能太大或模型没收敛）` };
  }

  /** 跑一次所选后端。返回 { ok, result }；失败把报错带回来，不吞 */
  async function runOnce(backend, task, { signal, dir } = {}) {
    return backend === 'api' ? runApi(task, { signal, dir }) : runCli(backend, task, { signal, dir });
  }

  async function approve(id) {
    const p = proposals.find((x) => x.id === id);
    if (!p) throw new Error('没有这个申请');
    if (p.status !== 'pending') throw new Error(`这个申请已经${p.status === 'done' ? '跑完' : p.status === 'rejected' ? '没同意' : '在跑'}了`);
    p.status = 'running';
    saveTasks();
    onEvent({ type: 'coding-proposal', proposal: { ...p, running: true } });
    // 在工单自己的工作区里跑：提案时记下的目录才是它的家，不能跟着"现在绑的目录"漂
    let outcome;
    try { outcome = await runOnce(p.backend, p.task, { dir: p.dir || undefined }); }
    catch (err) { outcome = { ok: false, result: `没跑成：${err.message}` }; }
    p.status = 'done';
    p.result = String(outcome.result || '').slice(0, MAX_RESULT_CHARS);
    saveTasks();
    onEvent({ type: 'coding-proposal', proposal: { ...p, done: true } });
    return { ...p };
  }

  function reject(id) {
    const p = proposals.find((x) => x.id === id);
    if (!p) throw new Error('没有这个申请');
    p.status = 'rejected';
    saveTasks();
    return { ...p };
  }

  function list(status) {
    return proposals.filter((p) => !status || p.status === status);
  }

  function setBackend(id) {
    if (id !== 'api' && !CLI_BACKENDS[id]) throw new Error(`没有这个后端：${id}`);
    if (id === 'api' && !apiReady()) throw new Error('接口后端不可用：对话的 API 设置里还没配好模型');
    state.backend = id;
    save();
    return { backend: state.backend };
  }
  function setDir(dir) {
    const d = String(dir || '').trim();
    if (d) {
      const full = path.resolve(d);
      if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) throw new Error(`项目目录不存在：${d}`);
    }
    state.projectsDir = d;
    save();
    return { projectsDir: state.projectsDir };
  }

  return {
    available, propose, approve, reject, list, runOnce, files, readFile, writeFile,
    get backend() { return state.backend; },
    get projectsDir() { return state.projectsDir; },
    /** 当前绑定目录所属的项目根（有 .git 就是仓库根） */
    project() { try { return projectOf(dirOf()); } catch { return ''; } },
    setBackend, setDir,
  };
}

module.exports = { createCoding, CLI_BACKENDS, API_BACKEND };
