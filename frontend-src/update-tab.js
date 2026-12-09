// 设置里的“更新”页（本机版）：看 GitHub 上有没有新版本，有就一键下载、换文件、重启，不用再去下载整包。
// 它的记忆、聊天和设置都在 data/ 里，更新不碰；换下来的旧文件备份在 data/update/。
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };

async function hub(path, body) {
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}
const day = (iso) => { try { return new Date(iso).toLocaleDateString('zh-CN'); } catch { return ''; } };

export function initUpdateTab() {
  const page = $('page-update');
  const tab = $('tab-update');
  if (!page || !tab) return;

  const status = el('p', '', 'hint');
  const versions = el('b', '版本');
  const checkBtn = el('button', '检查更新', 'qbtn');
  checkBtn.type = 'button';
  const goBtn = el('button', '更新', '');
  goBtn.type = 'button';
  goBtn.hidden = true;
  const pageLink = el('a', '查看发布页', 'qbtn');
  pageLink.target = '_blank';
  pageLink.rel = 'noopener noreferrer';
  pageLink.hidden = true;
  const notesBox = el('section', undefined, 'pref-group');
  const notesHead = el('h3', '更新说明');
  const notes = el('div', '', 'update-notes');
  notesBox.append(notesHead, el('div', undefined, 'pref-card')); notesBox.lastChild.append(notes);
  notesBox.hidden = true;

  const group = el('section', undefined, 'pref-group');
  const card = el('div', undefined, 'pref-card');
  const row = el('div', undefined, 'pref');
  const text = el('div', undefined, 'pref-text');
  text.append(versions, status);
  const actions = el('div', undefined, 'pref-actions');
  actions.append(checkBtn, goBtn, pageLink);
  row.append(text, actions);
  const foot = el('div', undefined, 'pref');
  foot.append(el('p', '只换程序文件：它的记忆、聊天、设置都在 data/ 里，更新不会动；换下来的旧文件备份在 data/update/。更新完会自动重启，页面过几秒自己刷新。国内网络可在启动前设置 HTTPS_PROXY 或 GITHUB_MIRROR。', 'hint'));
  card.append(row, foot);
  group.append(el('h3', '在线更新'), card);
  page.append(group, notesBox);

  let info = null;
  function show(r) {
    info = r;
    const canOneClick = !!(r.available && r.signed !== false);
    const pub = r.publishedAt ? `（${day(r.publishedAt)} 发布）` : '';
    versions.textContent = r.latest ? `当前 v${r.current} · GitHub 上最新 v${r.latest}` : `当前 v${r.current}`;
    if (r.error) {
      status.textContent = `查不到新版本：${r.error}（如在国内网络环境，可在启动前设置 HTTPS_PROXY 或直接去 GitHub 查看。）`;
    } else if (canOneClick) {
      status.textContent = `有新版本 v${r.latest}${pub}，点“更新”就行。`;
    } else if (r.available && r.signed === false) {
      status.textContent = `有新版本 v${r.latest}${pub}，但这一版 Release 未附带在线更新签名包，不能一键更新。${r.hasGit ? '可在仓库目录执行 git pull，或点右侧去 GitHub 手动下载。' : '请点右侧去 GitHub 手动下载。'}`;
    } else {
      status.textContent = '已经是最新的了。';
    }
    goBtn.hidden = !canOneClick;
    goBtn.textContent = canOneClick ? `更新到 v${r.latest}` : '更新';
    const linkHref = r.page || 'https://github.com/xiaoxiaomou/xuqiongshu/releases';
    pageLink.href = linkHref;
    if (r.available && r.signed === false) {
      pageLink.textContent = `去 GitHub 下载 v${r.latest}`;
      pageLink.hidden = false;
    } else if (r.error) {
      pageLink.textContent = '去 GitHub 查看';
      pageLink.hidden = false;
    } else if (r.page && r.available) {
      pageLink.textContent = '查看发布页';
      pageLink.hidden = false;
    } else {
      pageLink.hidden = true;
    }
    tab.classList.toggle('has-update', !!r.available);
    notesBox.hidden = !(r.notes && (r.available || r.latest === r.current));
    notesHead.textContent = r.available ? `v${r.latest} 的更新说明` : `v${r.latest} 的更新说明（你现在用的就是这一版）`;
    notes.textContent = r.notes || '';
  }
  async function check(force) {
    checkBtn.disabled = true;
    status.textContent = '正在问 GitHub……';
    try { show(force ? await hub('/hub/update/check', {}) : await hub('/hub/update')); } catch (err) {
      status.textContent = `查不到新版本：${err.message}`;
      pageLink.href = 'https://github.com/xiaoxiaomou/xuqiongshu/releases';
      pageLink.textContent = '去 GitHub 查看';
      pageLink.hidden = false;
    } finally { checkBtn.disabled = false; }
  }
  // 等新进程起来再刷新页面（走 /hub/update/status，不经过 GitHub API）
  function waitForRestart(to) {
    let tries = 0;
    const tick = async () => {
      tries++;
      try {
        const r = await hub('/hub/update/status').catch(() => hub('/hub/update'));
        if (r.current === to && !(r.state && r.state.busy)) { status.textContent = `已经是 v${to}，刷新页面……`; setTimeout(() => location.reload(), 600); return; }
      } catch { /* 还在重启 */ }
      if (tries > 90) { status.textContent = '重启得有点久。如果一直没好，关掉启动窗口再打开一次。'; return; }
      setTimeout(tick, 1500);
    };
    setTimeout(tick, 2500);
  }
  checkBtn.onclick = () => check(true);
  goBtn.onclick = async () => {
    if (!info || !info.available || info.signed === false) return;
    if (!confirm(`更新到 v${info.latest}？会先存好它的记忆，然后重启（大约十几秒）。`)) return;
    goBtn.disabled = true; checkBtn.disabled = true;
    status.textContent = `正在下载 v${info.latest} 并替换文件……`;
    const poll = setInterval(async () => {
      try {
        const st = await hub('/hub/update/status');
        if (st && st.state && st.state.step) status.textContent = `正在更新到 v${info.latest}：${st.state.step}……`;
      } catch { /* 忽略短暂断开 */ }
    }, 800);
    try {
      await hub('/hub/update', {});
      clearInterval(poll);
      status.textContent = `换好了，正在重启到 v${info.latest}……`;
      waitForRestart(info.latest);
    } catch (err) {
      clearInterval(poll);
      status.textContent = err.message;
      goBtn.disabled = false; checkBtn.disabled = false;
    }
  };
  // 一打开页面就悄悄看一次（服务器那边十分钟内只真的问一次 GitHub）；有新版本时“更新”那一页标个红点
  check(false);
  tab.addEventListener('click', () => { if (!info) check(false); });
}
