'use strict';
// Windows 上 npm 全局命令是 .cmd/.bat 垫片：spawn/execFile 不带扩展名直接 ENOENT，
// 带 shell:true 又会被 cmd.exe 按代码页转码（中文参数乱码）。
// 解法：按 PATH + PATHEXT 找到带扩展名的真路径，直接 spawn 那个文件。
// 例：npx → C:\Users\x\AppData\Roaming\npm\npx.cmd（spawn 它不会走 cmd.exe 的参数转码）。

const fs = require('node:fs');
const path = require('node:path');

const binCache = new Map();
function resolveBin(name) {
  if (binCache.has(name)) return binCache.get(name);
  const pathext = String(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  let hit = null;
  for (const dir of dirs) {
    for (const ext of pathext) { // 先带扩展名（能真跑的）
      try { if (fs.statSync(path.join(dir, name + ext)).isFile()) { hit = path.join(dir, name + ext); break; } } catch { /* 下一个 */ }
    }
    if (hit) break;
    try { if (fs.statSync(path.join(dir, name)).isFile()) { hit = path.join(dir, name + '.cmd'); break; } } catch { /* 这个目录没有 */ }
  }
  binCache.set(name, hit || name);
  return binCache.get(name);
}

module.exports = { resolveBin };
