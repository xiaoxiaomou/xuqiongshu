// 编程后端：任务提案制（用户同意才派给本机 CLI / 模型接口）、目录闸、路径闸、结果回带
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCoding, CLI_BACKENDS, API_BACKEND } = require('../src/coding');

test('coding: 提案不批不跑；批了跑通拿结果；批前目录没绑就报错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  const events = [];
  const c = createCoding({ root: dir, data: dir, onEvent: (e) => events.push(e.type) });
  // 没绑目录：提申请就该报错
  assert.throws(() => c.propose('claude', '读 a.txt'), /还没绑项目目录/);
  c.setDir(dir);
  const p = c.propose('claude', '读 a.txt，用一句话告诉我内容', '验证目录闸');
  assert.equal(p.status, 'pending');
  assert.ok(events.includes('coding-proposal'));
  // 没批没跑：list 里还是 pending，result 拿不到
  assert.equal(c.list('pending').length, 1);
  await assert.rejects(() => c.approve('wrong-id'), /没有这个申请/); // 名字错了就该报错（async 要 rejects）
  // 同意 → 派给 claude 真跑（本机装了就会跑）
  const done = await c.approve(p.id);
  assert.equal(done.status, 'done');
  assert.ok(done.result.length > 0);
  assert.ok(events.filter((t) => t === 'coding-proposal').length >= 2);
});

test('coding: 后端白名单、pi 输出解析、codex 输出清洗', () => {
  assert.deepEqual(Object.keys(CLI_BACKENDS).sort(), ['claude', 'codex', 'pi']);
  assert.equal(API_BACKEND.tools.length, 3); // api 后端只有三个受限文件工具
  // claude：JSON 的 result 字段
  assert.equal(CLI_BACKENDS.claude.pick('{"result":"a.txt 的内容是一行 hello world。"}'), 'a.txt 的内容是一行 hello world。');
  // pi：jsonl 里最后一条 assistant text
  const lines = [
    JSON.stringify({ type: 'session', id: 'x' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '第一段' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '第二段' }] } }),
  ];
  assert.equal(CLI_BACKENDS.pi.pick(lines.join('\n')), '第二段');
  // codex：去掉 exec/hook/tokens 这些行
  const raw = ['hook: PostToolUse', 'codex', '`a.txt` 一行 hello world。', 'tokens used', '22,451'].join('\n');
  assert.equal(CLI_BACKENDS.codex.pick(raw), '`a.txt` 一行 hello world。');
});

test('coding: 任务长度与后端合法性', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-'));
  const c = createCoding({ root: dir, data: dir });
  assert.throws(() => c.propose('nope', 'x'), /没有这个后端/);
  assert.throws(() => c.propose('claude', '   '), /任务不能为空/);
  assert.throws(() => c.propose('claude', 'x'.repeat(4001)), /任务太长/);
  c.setDir(dir);
  assert.equal(c.setBackend('pi').backend, 'pi');
  assert.throws(() => c.setBackend('xxx'), /没有这个后端/);
  assert.throws(() => c.setDir('G:/no/such/dir'), /项目目录不存在/); // 绑定时就校验，不留到跑任务才发现
});

test('coding: api 后端没配模型就拒绝；路径闸挡住越界与绝对路径', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  // 没传 complete/cfg：api 后端不可用
  const c = createCoding({ root: dir, data: dir });
  assert.equal(c.available().find((b) => b.id === 'api').ready, false);
  assert.throws(() => c.propose('api', '读 a.txt'), /还没配好模型/);
  assert.throws(() => c.setBackend('api'), /还没配好模型/);
  // 配了模型：api 后端可用（propose 通过；runOnce 走 runApi，这里只验到 propose 为止，不真打模型）
  const c2 = createCoding({ root: dir, data: dir, complete: async () => ({ text: 'done', calls: [] }), cfgOf: () => ({ baseUrl: 'https://x', model: 'm' }) });
  c2.setDir(dir);
  assert.equal(c2.available().find((b) => b.id === 'api').ready, true);
  const p = await c2.approve(c2.propose('api', '读 a.txt').id);
  assert.equal(p.status, 'done');
  assert.equal(p.result, 'done');
});

test('coding: 列工作区文件（一层）：目录在前、.git 不列、出不了项目目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-data-')); // 状态文件别落在工作区里，免得被列进文件树
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '.git')); // 版本库内部不列，但 .gitignore 这类文件照常列
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'bb');
  fs.writeFileSync(path.join(dir, 'a.md'), 'a');
  fs.writeFileSync(path.join(dir, 'src', 'x.js'), 'x');
  const c = createCoding({ root: dir, data });
  assert.throws(() => c.files(''), /还没绑项目目录/);
  c.setDir(dir);
  const root = c.files();
  assert.equal(root.path, '');
  assert.equal(root.entries[0].name, 'src'); // 目录排在文件前面
  assert.equal(root.entries[0].dir, true);
  assert.equal(root.entries[0].path, 'src');
  assert.deepEqual(root.entries.slice(1).map((e) => e.name).sort(), ['.gitignore', 'a.md', 'b.txt'].sort());
  assert.deepEqual(root.entries.slice(1).map((e) => e.name), root.entries.slice(1).map((e) => e.name).slice().sort((x, y) => x.localeCompare(y, 'zh')));
  assert.ok(!root.entries.some((e) => e.name === '.git'));
  const readme = root.entries.find((e) => e.name === 'a.md');
  assert.equal(readme.size, 1);
  const sub = c.files('src');
  assert.deepEqual(sub.entries.map((e) => e.path), ['src/x.js']);
  assert.throws(() => c.files('../'), /路径不合法/);
  assert.throws(() => c.files('src/x.js'), /不是目录/);
  assert.throws(() => c.files('nope'), /目录不存在/);
});

test('coding: 编辑器读/存：只碰工作区、二进制拒绝、换行保留、磁盘改过不覆盖', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-data-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\nworld\n');
  fs.writeFileSync(path.join(dir, 'crlf.js'), 'const x = 1;\r\nconst y = 2;\r\n');
  fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
  fs.mkdirSync(path.join(dir, 'sub'));
  const c = createCoding({ root: dir, data });
  assert.throws(() => c.readFile('a.txt'), /还没绑项目目录/);
  c.setDir(dir);
  const a = c.readFile('a.txt');
  assert.equal(a.text, 'hello\nworld\n');
  assert.equal(a.eol, 'lf');
  assert.equal(a.size, 12);
  const crlf = c.readFile('crlf.js');
  assert.equal(crlf.eol, 'crlf');
  assert.ok(crlf.text.includes('\r\n'));
  assert.throws(() => c.readFile('bin.dat'), /二进制/);
  assert.throws(() => c.readFile('sub'), /不是文件/);
  assert.throws(() => c.readFile('../x'), /不合法|出界/);
  assert.throws(() => c.readFile('nope.txt'), /没有这个文件/);
  await new Promise((r) => setTimeout(r, 25)); // 让 mtime 走一格，后一次写才能被判定为旧
  const w = c.writeFile('a.txt', 'hello\nworld!\n', a.mtime, 'lf');
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hello\nworld!\n');
  assert.equal(w.size, 13);
  assert.throws(() => c.writeFile('a.txt', 'stale\n', a.mtime, 'lf'), /被改过/); // 打开后磁盘变了：不覆盖
  const w2 = c.writeFile('crlf.js', 'const z = 3;\n', crlf.mtime, 'crlf');
  assert.equal(fs.readFileSync(path.join(dir, 'crlf.js'), 'utf8'), 'const z = 3;\r\n');
  assert.equal(w2.eol, 'crlf');
  assert.throws(() => c.writeFile('nope.txt', 'x', 0, 'lf'), /没有这个文件/);
});

test('coding: 任务历史落盘、重启后还在；工单记住自己的工作区与项目', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'xqs-coding-other-'));
  fs.mkdirSync(path.join(dir, '.git')); // 让项目根可判定（不然会一路往上找到系统盘的 .git）
  fs.mkdirSync(path.join(other, '.git'));
  const c1 = createCoding({ root: dir, data: dir });
  c1.setDir(dir);
  const p1 = c1.propose('claude', '读 a.txt');
  assert.equal(p1.dir, path.resolve(dir));
  assert.equal(p1.project, path.resolve(dir));
  // 换绑另一个目录再提一单：历史里两单要各自带着自己的目录，不能跟着"现在绑的目录"漂
  c1.setDir(other);
  const p2 = c1.propose('claude', '另一个目录的任务');
  assert.equal(p2.dir, path.resolve(other));
  // 重新起一个实例（模拟重启）：两单都从 coding-tasks.json 里回来
  const c2 = createCoding({ root: dir, data: dir });
  const list = c2.list();
  assert.equal(list.length, 2);
  assert.ok(list.some((t) => t.task === '读 a.txt' && t.dir === path.resolve(dir) && t.project === path.resolve(dir)));
  assert.ok(list.some((t) => t.task === '另一个目录的任务' && t.dir === path.resolve(other) && t.project === path.resolve(other)));
});

