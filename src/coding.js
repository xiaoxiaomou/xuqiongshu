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
const { execFile } = require('node:child_process');

const CLI_BACKENDS = {
  claude: {
    name: 'Claude Code', kind: 'cli', bin: 'claude',
    args: (task) => ['-p', '--output-format', 'json', '--allowedTools', 'Read,Edit,Write', '--', task],
    pick: (raw) => { try { return JSON.parse(raw).result || ''; } catch { return ''; } },
  },
  pi: {
    name: 'pi', kind: 'cli', bin: 'pi',
    args: (task) => ['-p', '--mode', 'json', '--no-mcp', '--tools', 'read,edit,write', '--', task],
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
    args: (task) => ['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', task],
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
  load();

  const dirOf = () => {
    const d = state.projectsDir || process.env.XQS_PROJECTS_DIR || '';
    if (!d) throw new Error('还没绑项目目录：在设置 → 编程里填，或设 XQS_PROJECTS_DIR 环境变量');
    const full = path.resolve(d);
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) throw new Error(`项目目录不存在：${d}`);
    return full;
  };
  /** 路径闸：只允许项目目录内的相对路径，出不去 */
  const safeFile = (rel) => {
    const p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!p || p.includes('\0')) throw new Error('路径不合法');
    if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) throw new Error(`只允许项目目录内的相对路径：${p}`);
    const full = path.resolve(dirOf(), p);
    if (full !== dirOf() && !full.startsWith(dirOf() + path.sep)) throw new Error(`路径出界了：${p}`);
    return { rel: p, full };
  };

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
    dirOf(); // 没绑目录就先说清楚
    const p = {
      id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      backend, task: t, why: String(why || '').slice(0, 300),
      status: 'pending', result: '', at: Date.now(),
    };
    proposals.push(p);
    onEvent({ type: 'coding-proposal', proposal: p });
    return p;
  }

  /** CLI 后端：派给本机命令行 */
  function runCli(backend, task, { signal } = {}) {
    return new Promise((resolve) => {
      const b = CLI_BACKENDS[backend];
      const cwd = dirOf();
      const child = execFile(b.bin, b.args(task), { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (signal && signal.aborted) return resolve({ ok: false, result: '停下了' });
        const raw = `${stdout || ''}${stderr ? `\n${stderr}` : ''}`;
        const result = String(b.pick(raw) || '').trim();
        if (err && !result) {
          const why = String(err.message || err).slice(0, 300);
          return resolve({ ok: false, result: `后端没跑成：${/ETIMEDOUT|ENOENT/.test(why) ? why : (why + (stderr ? `：${String(stderr).slice(0, 200)}` : ''))}` });
        }
        resolve({ ok: !err || !!result, result: result || raw.slice(0, MAX_RESULT_CHARS) || '(没有输出)' });
      });
      if (signal) signal.addEventListener('abort', () => { try { child.kill(); } catch { /* 已经没了 */ } }, { once: true });
      setTimeout(() => { try { child.kill(); } catch { /* 已退出 */ } }, RUN_TIMEOUT_MS);
    });
  }

  /** api 后端：用对话配好的模型 + 受限文件工具，自己读、改、写，最多来回 API_ROUNDS 轮 */
  async function runApi(task, { signal } = {}) {
    if (!apiReady()) return { ok: false, result: '接口后端不可用：对话的 API 设置里还没配好模型' };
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
            const { rel, full } = safeFile(args.file);
            if (!fs.existsSync(full)) throw new Error(`没有 ${rel}`);
            const text = fs.readFileSync(full, 'utf8');
            const from = Math.max(1, Number(args.from) || 1);
            const lines = text.split('\n');
            const slice = lines.slice(from - 1, from - 1 + Math.min(200, Number(args.lines) || 200))
              .map((l, i) => `${from + i}| ${l}`).join('\n');
            results.push({ name: call.name, ok: true, content: `${rel}（第 ${from} 行起）：\n${slice}` });
          } else if (call.name === 'edit_project_file') {
            const { rel, full } = safeFile(args.file);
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
            const { rel, full } = safeFile(args.file);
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
  async function runOnce(backend, task, { signal } = {}) {
    return backend === 'api' ? runApi(task, { signal }) : runCli(backend, task, { signal });
  }

  async function approve(id) {
    const p = proposals.find((x) => x.id === id);
    if (!p) throw new Error('没有这个申请');
    if (p.status !== 'pending') throw new Error(`这个申请已经${p.status === 'done' ? '跑完' : p.status === 'rejected' ? '没同意' : '在跑'}了`);
    p.status = 'running';
    onEvent({ type: 'coding-proposal', proposal: { ...p, running: true } });
    const { ok, result } = await runOnce(p.backend, p.task);
    p.status = 'done';
    p.result = String(result || '').slice(0, MAX_RESULT_CHARS);
    onEvent({ type: 'coding-proposal', proposal: { ...p, done: true } });
    return { ...p };
  }

  function reject(id) {
    const p = proposals.find((x) => x.id === id);
    if (!p) throw new Error('没有这个申请');
    p.status = 'rejected';
    return { ...p };
  }

  function list(status) {
    return proposals.filter((p) => !status || p.status === status).slice(-30);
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
    available, propose, approve, reject, list, runOnce,
    get backend() { return state.backend; },
    get projectsDir() { return state.projectsDir; },
    setBackend, setDir,
  };
}

module.exports = { createCoding, CLI_BACKENDS, API_BACKEND };
