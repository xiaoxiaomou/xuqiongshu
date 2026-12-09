// 编程后端：任务提案制（用户同意才派给本机 CLI）、目录闸、结果回带
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCoding, BACKENDS } = require('../src/coding');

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
  const run = c.approve(p.id);
  const done = await run;
  assert.equal(done.status, 'done');
  assert.ok(done.result.length > 0);
  assert.ok(events.filter((t) => t === 'coding-proposal').length >= 2);
});

test('coding: 后端白名单、pi 输出解析、codex 输出清洗', () => {
  assert.deepEqual(Object.keys(BACKENDS).sort(), ['claude', 'codex', 'pi']);
  // claude：JSON 的 result 字段
  assert.equal(BACKENDS.claude.pick('{"result":"a.txt 的内容是一行 hello world。"}'), 'a.txt 的内容是一行 hello world。');
  // pi：jsonl 里最后一条 assistant text
  const lines = [
    JSON.stringify({ type: 'session', id: 'x' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '第一段' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '第二段' }] } }),
  ];
  assert.equal(BACKENDS.pi.pick(lines.join('\n')), '第二段');
  // codex：去掉 exec/hook/tokens 这些行
  const raw = ['hook: PostToolUse', 'codex', '`a.txt` 一行 hello world。', 'tokens used', '22,451'].join('\n');
  assert.equal(BACKENDS.codex.pick(raw), '`a.txt` 一行 hello world。');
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
