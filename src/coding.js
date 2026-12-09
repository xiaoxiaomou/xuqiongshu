// 编程后端：把它写好的任务派给本机的编码 CLI（claude / pi / codex）去做。
// 它自己仍是那个"想清楚要做什么"的角色：读代码、定位问题、写清任务、验收结果——动手交给后端 CLI。
// 安全三闸：
//   1. 目录闸：任务只在绑定的项目目录里跑（XQS_PROJECTS_DIR 或设置里填），路径出不去；
//   2. 命令闸：三个后端都按白名单收工具——claude 禁 Bash，pi 只留 read/edit/write，codex 用 workspace-write 沙盒；
//   3. 审批闸：任务先写成申请，用户在页面点同意才执行（同 selfcode 的提案制）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const BACKENDS = {
  claude: {
    name: 'Claude Code',
    bin: 'claude',
    args: (task) => ['-p', '--output-format', 'json', '--allowedTools', 'Read,Edit,Write', '--', task],
    pick: (raw) => { try { return JSON.parse(raw).result || ''; } catch { return ''; } },
  },
  pi: {
    name: 'pi',
    bin: 'pi',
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
    name: 'Codex',
    bin: 'codex',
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
const MAX_TASK_CHARS = 4000;
const MAX_RESULT_CHARS = 12000;
const RUN_TIMEOUT_MS = 10 * 60 * 1000;

function createCoding({ root, data, onEvent = () => {} } = {}) {
  const state = { backend: 'claude', projectsDir: '' };
  const proposals = []; // { id, backend, task, why, status: pending|running|done|rejected, result, at }

  function load() {
    try {
      const bag = JSON.parse(fs.readFileSync(path.join(data, 'coding.json'), 'utf8'));
      if (bag && typeof bag === 'object') {
        if (BACKENDS[bag.backend]) state.backend = bag.backend;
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

  /** 哪个后端可用（本机装了命令行就算，认证与否跑一次才知道） */
  function available() {
    return Object.entries(BACKENDS).map(([id, b]) => ({ id, name: b.name, bin: b.bin }));
  }

  function propose(backend, task, why = '') {
    if (!BACKENDS[backend]) throw new Error(`没有这个后端：${backend}`);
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

  /** 跑一次后端。返回 { ok, result }；失败把报错带回来，不吞 */
  function runOnce(backend, task, { signal } = {}) {
    return new Promise((resolve) => {
      const b = BACKENDS[backend];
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
    if (!BACKENDS[id]) throw new Error(`没有这个后端：${id}`);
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

module.exports = { createCoding, BACKENDS };
