'use strict';
// 极简 MCP stdio 客户端：spawn 服务器进程，initialize → tools/list → tools/call。
// 协议就三件事：请求带 id、通知没 id、一行一个 JSON。够用就好。

const { spawn } = require('node:child_process');
const { resolveBin } = require('./bin-resolve');

class McpClient {
  constructor(cfg) {
    this.cfg = cfg; // { command, args, env }
    this.proc = null;
    this.tools = [];
    this.toolsAt = 0;
    this.pending = new Map();
    this.buffer = '';
    this.dead = false;
  }

  async start() {
    if (this.proc) return;
    // Windows 上 npx/npm 这类是 .cmd 垫片：不带扩展名 spawn 直接 ENOENT，
    // 带扩展名的 .cmd 又要 shell:true 才跑得动（CreateProcess 不执行批处理）。
    // 但 Node 的 shell:true 只拼接不加引号，路径带空格（C:\Program Files\…）会被 cmd.exe 拆断。
    // 所以 shell 模式下自己拼命令字符串，路径引号化；参数都是 ASCII（包名、flag），转码无影响。
    const bin = resolveBin(this.cfg.command);
    const args = this.cfg.args || [];
    const proc = spawn(/\.(cmd|bat)$/i.test(bin)
      ? `"${bin}" ${args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ')}`.trim()
      : bin, [], {
      env: { ...process.env, ...(this.cfg.env || {}) },
      windowsHide: true,
      shell: /\.(cmd|bat)$/i.test(bin),
    });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => this.onData(d));
    proc.stderr.on('data', () => {}); // 服务器自己的日志，不进对话
    proc.on('exit', () => {
      this.dead = true;
      const err = new Error('MCP 服务器进程退出了');
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
    });
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'xuqiongshu', version: '1.0' },
    });
    this.notify('notifications/initialized');
    await this.refreshTools();
  }

  onData(d) {
    this.buffer += d;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'MCP 错误'));
        else resolve(msg.result);
      } else if (msg.method === 'notifications/tools/list_changed') {
        this.refreshTools().catch(() => {});
      }
    }
  }

  send(obj) {
    if (!this.proc || this.dead) return;
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 服务器 ${method} 超时（30 秒）`));
      }, 30000);
      this.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params) { this.send({ jsonrpc: '2.0', method, params }); }

  async refreshTools() {
    const r = await this.request('tools/list', {});
    this.tools = (r.tools || []).map((t) => ({
      name: t.name,
      description: t.description || '',
      parameters: t.inputSchema || { type: 'object', properties: {} },
    }));
    this.toolsAt = Date.now();
  }

  async call(name, args) {
    const r = await this.request('tools/call', { name, arguments: args || {} });
    const parts = Array.isArray(r?.content) ? r.content : [];
    const text = parts.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (r?.isError) throw new Error(text || 'MCP 工具调用失败');
    return text;
  }

  stop() {
    if (this.proc) { try { this.proc.kill(); } catch { /* 已经死了 */ } }
    this.proc = null;
    this.tools = [];
    this.dead = false;
  }
}

module.exports = { McpClient };
