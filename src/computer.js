'use strict';
// 操作电脑（Computer Use 思路）：截图给它看，它回坐标和按键，pyautogui 去点、去敲。
// 只在「对话」时可用（对方在设置里打开「操作电脑」）；截图走 vision 的存图，前端照常能看到。
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PY = process.env.PY || 'python';
const SCRIPT = path.join(os.tmpdir(), 'xqs-cu.py');
const SCRIPT_SRC = `
import json, sys, pyautogui
pyautogui.FAILSAFE = True   # 鼠标甩到屏幕角会紧急刹车，防它点飞
pyautogui.PAUSE = 0.08      # 每步之间喘口气，屏幕上看得见它在做
def act(a):
    kind = a.get('action')
    if kind == 'move':
        pyautogui.moveTo(int(a['x']), int(a['y']), duration=float(a.get('dur', 0.25)))
        return '移到 (%s, %s)' % (a['x'], a['y'])
    if kind == 'click':
        x, y = int(a['x']), int(a['y'])
        pyautogui.click(x, y, clicks=int(a.get('clicks', 1)), button=a.get('button', 'left'))
        return '点了 (%s, %s)' % (x, y)
    if kind == 'type':
        pyautogui.typewrite(a['text'], interval=float(a.get('interval', 0.03)))
        return '敲了 %d 个字' % len(a['text'])
    if kind == 'paste':
        import subprocess
        subprocess.run(['clip'], input=a['text'].encode('utf-16le'), check=False)
        pyautogui.hotkey('ctrl', 'v')
        return '贴了一段字'
    if kind == 'key':
        pyautogui.hotkey(*a['combo'].split('+'))
        return '按了 %s' % a['combo']
    if kind == 'scroll':
        pyautogui.scroll(int(a['amount']), x=int(a.get('x', 0)), y=int(a.get('y', 0)))
        return '滚了 %s' % a['amount']
    if kind == 'drag':
        pyautogui.dragTo(int(a['x']), int(a['y']), duration=float(a.get('dur', 0.4)))
        return '拖到 (%s, %s)' % (a['x'], a['y'])
    if kind == 'screenshot':
        import base64
        img = pyautogui.screenshot()
        import io
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        return {'__shot__': base64.b64encode(buf.getvalue()).decode()}
    return '不认识的动作：' + kind
try:
    print(json.dumps({'ok': True, 'what': act(json.loads(sys.argv[1]))}))
except Exception as e:
    print(json.dumps({'ok': False, 'err': str(e)}))
`;

let ready = false;
function ensureScript() {
  if (ready) return;
  fs.writeFileSync(SCRIPT, SCRIPT_SRC, 'utf8');
  ready = true;
}

/** 跑一个动作：{ action: move|click|type|paste|key|scroll|drag|screenshot, ... }。screenshot 返回 base64 PNG。 */
function act(action) {
  ensureScript();
  return new Promise((resolve, reject) => {
    const p = spawn(PY, [SCRIPT, JSON.stringify(action)], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(err.trim() || `动作没跑成（退出码 ${code}）`));
      try {
        const r = JSON.parse(out);
        const shot = r.__shot__ || (r.what && typeof r.what === 'object' ? r.what.__shot__ : null);
        if (shot) return resolve({ shot });
        if (!r.ok) return reject(new Error(r.err || '动作没跑成'));
        resolve({ what: typeof r.what === 'string' ? r.what : JSON.stringify(r.what) });
      } catch { reject(new Error('动作返回的不是 JSON')); }
    });
  });
}

/** 截图存进 vision 的图库（前端能看到），返回 image id。 */
async function capture({ vision, memory }) {
  const r = await act({ action: 'screenshot' });
  return vision.save(Buffer.from(r.shot, 'base64'), 'png', 'screen');
}

module.exports = { act, capture };
