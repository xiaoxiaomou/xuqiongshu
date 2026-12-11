'use strict';
// 市场：skill 包（把几样能力打包成一个开关）+ MCP 服务器（下载启用后它的工具就归它用）+ SkillHub skill。
// skill 包直接操作 skills 的开关；MCP 走 stdio 客户端，工具以 mcp__<服务器>__<工具> 暴露。

const { McpClient } = require('./mcp');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// skill 包：一包 = 几个已有 skill 的组合，下载启用后这几样一起开
const SKILL_PACKS = [
  { id: 'research', name: '查资料', desc: '搜索、深度搜索、像人一样逛网页、在你发过的文件里找段落', tools: ['web', 'browse', 'library'] },
  { id: 'writing', name: '写本子', desc: '写、改、翻自己的本子（随笔集）', tools: ['notebook'] },
  { id: 'media', name: '看图画画', desc: '搜图、看图、翻旧图、简单画画、AI 画图', tools: ['images', 'lookAgain', 'draw', 'paint'] },
  { id: 'code', name: '跑代码', desc: '写一段 JavaScript 在沙盒里算东西、处理表格', tools: ['code'] },
  { id: 'schedule', name: '定时', desc: '答应的事定好时间，到点去做、主动说', tools: ['schedule'] },
  { id: 'world', name: '天穹世界', desc: '在 world.xuqiongshu.com 里观察、探索和行动（要先绑定密钥）', tools: ['tianqiong'] },
];

// MCP 服务器目录：stdio 启动，命令都是 npx 拉官方服务器
const MCP_CATALOG = [
  { id: 'fs', name: '文件系统', desc: '读、列、搜授权目录里的文件（路径在安装时填）', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'], argHint: '允许访问的目录，如 C:\\Users\\xiao\\Desktop\\共享' },
  { id: 'time', name: '时间', desc: '服务器时间的权威读数（时区转换、当前时刻）', command: 'npx', args: ['-y', '@modelcontextprotocol/server-time'] },
  { id: 'fetch', name: '网页抓取', desc: '抓网页正文转 markdown（比 read_page 更结构化）', command: 'npx', args: ['-y', '@modelcontextprotocol/server-fetch'] },
  { id: 'memory', name: '持久记忆', desc: '跨对话的键值记忆（remember/recall），不占它的脑子', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
];

let state = { packs: {}, mcps: [], hub: {} }; // packs: {packId: on}; mcps: [{id,name,command,args,env,on}]; hub: {id: skill}
let skillsRef = null; // skills 模块：包开关直接落到各 skill 的开关上
let save = () => {};

function setup({ skills, saved, initial }) {
  skillsRef = skills;
  if (initial && typeof initial === 'object') state = { packs: {}, mcps: [], hub: {}, ...initial };
  save = (v = state) => saved(v);
}

const pack = (id) => SKILL_PACKS.find((p) => p.id === id);
const mcpCfg = (id) => state.mcps.find((m) => m.id === id);
const clients = new Map(); // id → McpClient

function packPacks() {
  return SKILL_PACKS.map((p) => ({ ...p, on: !!state.packs[p.id] }));
}

function mcpList() {
  return state.mcps.map((m) => {
    const c = clients.get(m.id);
    return { ...m, on: !!m.on, tools: c && !c.dead ? c.tools.length : 0 };
  });
}

/** 推荐 MCP 目录：内置官方服务器，标注是否已装。 */
function mcpCatalog() {
  return MCP_CATALOG.map((c) => ({ ...c, installed: !!mcpCfg(c.id) }));
}

async function setPack(id, on) {
  const p = pack(id);
  if (!p) throw Object.assign(new Error(`没有这个 skill 包：${id}`), { status: 400 });
  state.packs[id] = on;
  if (skillsRef) for (const skillId of p.tools) {
    try { await skillsRef.set(skillId, on); } catch { /* 这个 skill 现在不可用（比如没绑密钥），跳过 */ }
  }
  save(state);
  return { packs: packPacks() };
}

async function addMcp(cfg) {
  const id = String(cfg.id || '').trim();
  const name = String(cfg.name || id).trim();
  const command = String(cfg.command || '').trim();
  if (!id || !command) throw Object.assign(new Error('id 和启动命令都要填'), { status: 400 });
  if (mcpCfg(id)) throw Object.assign(new Error(`已经装过这个 MCP 服务器：${id}`), { status: 400 });
  const item = { id, name, command, args: Array.isArray(cfg.args) ? cfg.args.map(String) : [], env: {}, on: false };
  state.mcps.push(item);
  save(state);
  return { mcps: mcpList() };
}

async function setMcp(id, on) {
  const m = mcpCfg(id);
  if (!m) throw Object.assign(new Error(`没有这个 MCP 服务器：${id}`), { status: 400 });
  m.on = on;
  save(state);
  if (!on) { const c = clients.get(id); if (c) { c.stop(); clients.delete(id); } return { mcps: mcpList() }; }
  const client = new McpClient(m);
  clients.set(id, client);
  try { await client.start(); } catch (err) { clients.delete(id); m.on = false; save(state); throw err; }
  return { mcps: mcpList() };
}

async function removeMcp(id) {
  const i = state.mcps.findIndex((m) => m.id === id);
  if (i < 0) throw Object.assign(new Error(`没有这个 MCP 服务器：${id}`), { status: 400 });
  const c = clients.get(id);
  if (c) { c.stop(); clients.delete(id); }
  state.mcps.splice(i, 1);
  save(state);
  return { mcps: mcpList() };
}

/** 给模型看的工具清单：启用的 MCP 服务器全量工具，名字加前缀。 */
function mcpTools() {
  const out = [];
  for (const m of state.mcps) {
    if (!m.on) continue;
    const c = clients.get(m.id);
    if (!c || c.dead) continue;
    for (const t of c.tools) {
      out.push({
        name: `mcp__${m.id}__${t.name}`,
        description: `[MCP · ${m.name}] ${t.description || ''}`.trim(),
        parameters: t.parameters,
      });
    }
  }
  return out;
}

/** 模型调 MCP 工具：拆前缀，找到服务器，转给它。 */
async function callMcp(name, args, emit) {
  const parts = String(name).split('__');
  if (parts.length < 3 || parts[0] !== 'mcp') throw new Error(`不是 MCP 工具：${name}`);
  const id = parts[1];
  const tool = parts.slice(2).join('__');
  const m = mcpCfg(id);
  const c = clients.get(id);
  if (!m || !c || c.dead) throw new Error(`MCP 服务器 ${id} 没在运行`);
  emit?.({ type: 'action', text: `用 MCP「${m.name}」：${tool}`, ids: [] });
  return await c.call(tool, args);
}

// ---- SkillHub（skillhub.cn）：搜 skill、装 skill、启用后正文进 system prompt ----
const HUB_DIR = path.join(__dirname, '..', 'skills'); // SkillHub skill 落盘目录
const hubCliPath = () => {
  for (const c of [process.env.SKILLHUB_CLI, path.join(os.homedir(), '.skillhub', 'skills_store_cli.py')]) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
};

function hubRun(args) {
  return new Promise((resolve, reject) => {
    const cli = hubCliPath();
    if (!cli) return reject(Object.assign(new Error('没找到 skillhub CLI（装一次：curl -fsSL https://skillhub.cn/install/install.sh | bash）'), { status: 500 }));
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
    const p = spawn('python', [cli, ...args], { env, windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(Object.assign(new Error(err.trim() || `skillhub 退出码 ${code}`), { status: 502 }))));
  });
}

/** 从 SkillHub（skillhub.cn）搜 skill。返回 [{ slug, handle, publicSlug, name, description, version }]。 */
async function searchHub(q) {
  const raw = await hubRun(['search', String(q || '').trim(), '--json', '--search-limit', '12']);
  const data = JSON.parse(raw);
  return (data.results || []).map((r) => ({
    slug: r.slug,
    handle: (r.namespace && r.namespace.handle) || '',
    publicSlug: r.publicSlug || r.slug,
    name: r.name,
    description: String(r.description || '').split('\n')[0].slice(0, 120),
    version: r.version,
  }));
}

/** SkillHub 排行：skillhub skill rankings --type <type>。返回前 12 名 [{ rank, slug, name, description, downloads, stars }]。 */
async function hubRankings(type) {
  const t = ['hot', 'featured', 'newest', 'recommended', 'trending', 'paid'].includes(type) ? type : 'hot';
  const raw = await hubRun(['skill', 'rankings', '--type', t]);
  let data;
  try { data = JSON.parse(raw); } catch { throw Object.assign(new Error('排行数据解析失败'), { status: 502 }); }
  return (data.skills || []).slice(0, 12).map((s, i) => ({
    rank: i + 1,
    slug: (s.namespace && s.namespace.canonicalName) || s.slug,
    handle: (s.namespace && s.namespace.handle) || '',
    publicSlug: (s.namespace && s.namespace.publicSlug) || s.slug,
    name: s.name,
    description: String(s.description_zh || s.description || '').split(String.fromCharCode(10))[0].slice(0, 100),
    downloads: s.downloads || 0,
    stars: s.stars || 0,
    category: s.category || '',
  }));
}

function hubEntry(id) {
  return state.hub[id];
}

function hubList() {
  return Object.values(state.hub).map((h) => ({ ...h, on: !!h.on }));
}

/** 安装一个 SkillHub skill：skillhub CLI 下载到 skills/，SKILL.md 正文存进状态（注入用）。 */
async function installHub(slug) {
  const parts = String(slug || '').replace(/^@/, '').split('/');
  const handle = parts[0] || '';
  const publicSlug = parts[1] || '';
  if (!handle || !publicSlug) throw Object.assign(new Error('skill 标识要形如 @handle/skill-name'), { status: 400 });
  // --force：已装过同名 skill 时覆盖重装，不报 Target exists（装好了但目录在，直接覆盖即可）
  await hubRun(['install', publicSlug, '--namespace', handle, '--dir', HUB_DIR, '--json', '--force']);
  const dir = path.join(HUB_DIR, `@${handle}`, publicSlug);
  const skillFile = fs.existsSync(path.join(dir, 'SKILL.md')) ? path.join(dir, 'SKILL.md') : null;
  if (!skillFile) throw Object.assign(new Error('装好了但没找到 SKILL.md'), { status: 502 });
  const raw = fs.readFileSync(skillFile, 'utf-8');
  const fm = raw.match(/^---\n[\s\S]*?\n---\n?/);
  const body = raw.replace(fm ? fm[0] : '', '').trim();
  const meta = fm ? fm[0] : '';
  const name = (meta.match(/^name:\s*(.+)$/m) || [])[1] || publicSlug;
  const id = `${handle}__${publicSlug}`;
  state.hub[id] = { id, slug: `@${handle}/${publicSlug}`, name: String(name).trim(), desc: String((meta.match(/^description:\s*\|\n?([\s\S]*?)(?=\n\w|$)/m) || [])[1] || '').trim().slice(0, 120), body, dir, on: true };
  save(state);
  return { hub: hubList() };
}

async function removeHub(id) {
  const h = hubEntry(id);
  if (!h) throw Object.assign(new Error(`没装过这个 skill：${id}`), { status: 400 });
  try { fs.rmSync(h.dir, { recursive: true, force: true }); } catch { /* 落盘目录没了也算删掉 */ }
  delete state.hub[id];
  save(state);
  return { hub: hubList() };
}

async function setHub(id, on) {
  const h = hubEntry(id);
  if (!h) throw Object.assign(new Error(`没装过这个 skill：${id}`), { status: 400 });
  h.on = on;
  save(state);
  return { hub: hubList() };
}

/** 已启用的 SkillHub skill 正文，拼给 system prompt（每个截 5000 字防撑爆）。 */
function hubPrompt() {
  const parts = Object.values(state.hub).filter((h) => h.on && h.body);
  if (!parts.length) return '';
  const MAX = 5000;
  return parts.map((h) => `## ${h.name}（从 SkillHub 装的 skill）\n${h.body.length > MAX ? h.body.slice(0, MAX) + '\n…（截断）' : h.body}`).join('\n\n');
}

module.exports = { SKILL_PACKS, MCP_CATALOG, setup, packPacks, mcpList, mcpCatalog, setPack, addMcp, setMcp, removeMcp, mcpTools, callMcp, searchHub, hubRankings, hubList, installHub, removeHub, setHub, hubPrompt };
