// 对话和右栏（它的状态）中间那道缝：左右拖动调宽度，记在这台浏览器里，双击还原。
// 只改右栏宽度（--state-w），不碰任何数据、接口和别的面板；右栏收进抽屉的时候拖动条自动藏起来。
const KEY = 'state-panel-w';
const MIN_W = 260;
const MAX_W = 680;

const root = document.documentElement;
const aside = () => document.getElementById('summary');
const maxWidth = () => Math.max(MIN_W + 20, Math.min(MAX_W, Math.round(innerWidth * 0.55)));
const clampWidth = (w) => Math.max(MIN_W, Math.min(maxWidth(), Math.round(w)));

function applyWidth(w) {
  if (!Number.isFinite(w) || w <= 0) return;
  const px = clampWidth(w);
  root.style.setProperty('--state-w', `${px}px`);
  const grip = document.getElementById('stateResize');
  if (grip) grip.setAttribute('aria-valuenow', String(px));
}

function remember(px) {
  try { localStorage.setItem(KEY, String(px)); } catch { /* 私密模式记不住就算了 */ }
}

try {
  const saved = Number(localStorage.getItem(KEY));
  if (Number.isFinite(saved) && saved > 0) applyWidth(saved);
} catch { /* 读不到就用默认宽度 */ }

const grip = document.getElementById('stateResize');
if (grip) {
  let from = null;
  const widthNow = () => {
    const box = aside();
    return box ? box.getBoundingClientRect().width : clampWidth(parseFloat(root.style.getPropertyValue('--state-w')) || 312);
  };
  const setTo = (w, keep = true) => {
    const px = clampWidth(w);
    applyWidth(px);
    if (keep) remember(px);
    return px;
  };
  grip.setAttribute('aria-valuemin', String(MIN_W));
  grip.setAttribute('aria-valuemax', String(maxWidth()));
  grip.setAttribute('aria-valuenow', String(Math.round(widthNow())));

  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !aside()) return;
    e.preventDefault();
    from = { x: e.clientX, w: widthNow() };
    try { grip.setPointerCapture(e.pointerId); } catch { /* 合成事件没有真实指针 */ }
    grip.classList.add('dragging');
    document.body.classList.add('state-resizing');
    grip.setAttribute('aria-valuemax', String(maxWidth()));
  });
  grip.addEventListener('pointermove', (e) => {
    if (from) setTo(from.w - (e.clientX - from.x), false); // 往左拖：右栏变宽
  });
  const stop = (e) => {
    if (!from) return;
    from = null;
    grip.classList.remove('dragging');
    document.body.classList.remove('state-resizing');
    try { grip.releasePointerCapture(e.pointerId); } catch { /* 已经松手了 */ }
    remember(clampWidth(widthNow())); // 松手才写盘，拖的过程中不一直写
  };
  grip.addEventListener('pointerup', stop);
  grip.addEventListener('pointercancel', stop);
  grip.addEventListener('dblclick', () => {
    root.style.removeProperty('--state-w');
    try { localStorage.removeItem(KEY); } catch { /* 算了 */ }
    grip.setAttribute('aria-valuenow', String(Math.round(widthNow())));
  });
  grip.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setTo(widthNow() + (e.key === 'ArrowLeft' ? 16 : -16));
  });
}

// 窗口变窄时把记住的宽度收回到当前能放下的范围，但不动用户存的值
addEventListener('resize', () => {
  const current = parseFloat(getComputedStyle(root).getPropertyValue('--state-w'));
  if (Number.isFinite(current) && current > maxWidth()) applyWidth(maxWidth());
});
