// 设置里的几页：Skills 和它总结的做法、精力与困意、提示词、导入（从 brain.js 拆出来）
// 打开设置时要重新读的，推进 prefsFills
const $ = (id) => document.getElementById(id);

export function setupPrefsPanels({ api, el, prefsFills }) {

  // Skills：它对外能做的事，一样一个开关
  function renderSkills(list) {
    const box = $('skillList');
    box.replaceChildren(...list.map((s) => {
      const row = el('div', undefined, 'pref compact');
      const text = el('div', undefined, 'pref-text');
      text.append(el('b', s.name), el('p', s.desc, 'hint'));
      const sw = el('button', s.on ? '开' : '关', 'switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(s.on));
      sw.setAttribute('aria-label', s.name);
      sw.onclick = async () => {
        sw.disabled = true;
        if (!s.on && s.warn && !confirm(s.warn)) { sw.disabled = false; return; }
        try { renderSkills((await api('/api/skills', { id: s.id, on: !s.on })).skills); } catch (err) { alert(err.message); sw.disabled = false; }
      };
      row.append(text, sw);
      return row;
    }));
  }
  async function fillSkills() {
    try { renderSkills((await (await fetch('/api/skills')).json()).skills); } catch { $('skillList').replaceChildren(el('p', '读不到', 'hint skill-empty')); }
    try { renderMethods((await (await fetch('/api/methods')).json()).methods); } catch { $('methodList').replaceChildren(el('p', '读不到', 'hint skill-empty')); }
  }
  function renderMethods(list) {
    if (!list.length) { $('methodList').replaceChildren(el('p', '它还没有总结过做法', 'hint skill-empty')); return; }
    $('methodList').replaceChildren(...list.map((m) => {
      const box = el('details', undefined, 'method');
      const head = el('summary');
      head.append(el('b', m.name), el('span', ` · ${m.when}`, 'hint'));
      const meta = el('p', `${m.versions > 1 ? `改过 ${m.versions - 1} 次 · ` : ''}翻出来用过 ${m.reads} 次`, 'hint');
      const del = el('button', '删掉', 'ghost');
      del.type = 'button';
      del.onclick = async () => {
        if (!confirm(`删掉它总结的做法「${m.name}」？它会知道是你删的`)) return;
        try { renderMethods((await api('/api/methods/drop', { name: m.name })).methods); } catch (err) { alert(err.message); }
      };
      box.append(head, el('pre', m.steps, 'method-steps'), meta, del);
      return box;
    }));
  }
  // 精力与困意（可选，默认关 = 满血）
  function renderFatigue(on) {
    $('fatigue').textContent = on ? '开' : '关';
    $('fatigue').setAttribute('aria-checked', String(on));
    $('forceSleepRow').hidden = !on; // 不睡觉，也就没有“去睡”
  }
  async function fillTireless() {
    try { renderFatigue((await (await fetch('/api/fatigue')).json()).fatigue === true); } catch { /* 读不到就先显示关 */ }
  }
  $('fatigue').onclick = async () => {
    const on = $('fatigue').getAttribute('aria-checked') !== 'true';
    $('fatigue').disabled = true;
    try { renderFatigue((await api('/api/fatigue', { fatigue: on })).fatigue === true); } catch (err) { alert(err.message); }
    $('fatigue').disabled = false;
  };
  // 设置里手动写的提示词
  let promptMax = 4000;
  const promptCount = () => { $('promptCount').textContent = `${$('promptInput').value.length} / ${promptMax}`; };
  async function fillPrompt() {
    try {
      const r = await (await fetch('/api/prompt')).json();
      promptMax = r.max || promptMax;
      $('promptInput').value = r.text || '';
      promptCount();
    } catch { $('promptNote').textContent = '：读不到'; }
  }
  $('promptInput').oninput = () => { promptCount(); $('promptNote').textContent = ''; };
  $('promptSave').onclick = async () => {
    $('promptNote').textContent = '';
    try {
      const r = await api('/api/prompt', { text: $('promptInput').value });
      $('promptInput').value = r.text;
      promptCount();
      $('promptNote').textContent = r.text ? '：存好了，下一句起生效' : '：清空了';
    } catch (err) { $('promptNote').textContent = `：${err.message}`; }
  };
  let importing = null; // 'chat' | 'memory'
  $('importChat').onclick = () => { importing = 'chat'; $('importFile').value = ''; $('importFile').click(); };
  $('importChatHelp').onclick = () => {
    const sample = [
      { role: 'user', content: '你好', at: '2026-11-01 20:30' },
      { role: 'assistant', content: '你好呀', at: '2026-11-01 20:31' },
    ];
    $('importSample').href = URL.createObjectURL(new Blob([JSON.stringify(sample, null, 2)], { type: 'application/json' }));
    $('importHelp').showModal();
  };
  $('closeImportHelp').onclick = () => $('importHelp').close();
  $('importMemory').onclick = () => { importing = 'memory'; $('importFile').value = ''; $('importFile').click(); };
  $('importFile').onchange = async () => {
    const file = $('importFile').files[0];
    if (!file || !importing) return;
    const kind = importing;
    importing = null;
    let data;
    try { data = JSON.parse(await file.text()); } catch { alert('这个文件不是 JSON，读不了'); return; }
    try {
      if (kind === 'chat') {
        const list = data && Array.isArray(data.messages) ? data.messages : data;
        if (!Array.isArray(list)) throw new Error('不是聊天记录：应该是一个列表，或 { "messages": [...] }。点“?”看格式');
        // 日期时间按这台设备的时区换成时间戳（服务器可能在别的时区）
        const toMs = (at) => (typeof at === 'string' && !/^\d+$/.test(at.trim()) ? Date.parse(at.trim().replace(' ', 'T')) : at);
        const messages = list.map((m) => (m && typeof m === 'object' ? { ...m, at: toMs(m.at) } : m));
        const r = await api('/api/history/import', { messages });
        alert(r.added ? `导入了 ${r.added} 条聊天记录，它记起了 ${r.remembered} 段对话${r.skipped ? `；${r.skipped} 条格式不对，跳过了` : ''}` : r.skipped ? `没有导入：${r.skipped} 条格式不对（缺 role、at 或内容）。点“?”看格式` : '没有新的聊天记录（都已经在了）');
      } else {
        if (!confirm('导入会整个换掉它现在的全部记忆（现在的会先另存一份备份）。确定吗？')) return;
        const r = await api('/api/import', data);
        alert(`换好了：${r.sources} 个神经元。原来的记忆另存为 ${r.backup}`);
      }
      location.reload();
    } catch (err) { alert(err.message); }
  };

  // 天穹世界（world.xuqiongshu.com）原生走一步接入设置
  let worldView = null;
  function renderWorld(w) {
    worldView = w;
    if (!$('worldState')) return;
    const aliveText = w.last && w.last.alive === false ? ' · 已死亡' : (w.last && w.last.busy && w.last.doing ? ` · 正在${w.last.doing}` : (w.ready ? ' · 运行中' : ''));
    $('worldState').textContent = w.ready ? `已连接${aliveText}` : (w.hasKey ? '已绑定（未启用）' : '未连接');
    if (w.last && w.last.error) {
      $('worldStatus').textContent = `上次连接异常：${w.last.error}`;
    } else if (w.ready) {
      $('worldStatus').textContent = `已绑定密钥 ${w.keyMask || ''} · 接口 ${w.baseUrl}/api/v1/agent/step`;
    } else if (w.hasKey) {
      $('worldStatus').textContent = `已存密钥 ${w.keyMask || ''}，打开下方「启用接入」即可让它进入天穹世界。`;
    } else {
      $('worldStatus').textContent = '绑定你在天穹世界生成的 AI 密钥后，它就能通过「走一步」接口在世界里观察、生活和行动，并把经历记进记忆里。';
    }
    const en = $('worldEnabled');
    en.textContent = w.enabled ? '开' : '关';
    en.setAttribute('aria-checked', String(!!w.enabled));
    const ap = $('worldAutoPlay');
    ap.textContent = w.autoPlay ? '开' : '关';
    ap.setAttribute('aria-checked', String(!!w.autoPlay));
    $('worldUrl').value = w.baseUrl || 'https://world.xuqiongshu.com';
    $('worldKey').placeholder = w.hasKey ? `已存 ${w.keyMask}（留空保存则沿用原密钥）` : 'tqa_你的密钥';
    $('worldObserve').hidden = !w.hasKey;
    $('worldDisconnect').hidden = !w.hasKey;
    const obsText = [w.last?.events ? `【事件】\n${w.last.events}` : '', w.last?.observation || ''].filter(Boolean).join('\n\n');
    $('worldObsRow').hidden = !obsText;
    $('worldObs').textContent = obsText;
  }
  async function fillWorld() {
    if (!$('worldState')) return;
    try { renderWorld(await api('/api/tianqiong')); } catch { $('worldStatus').textContent = '读不到天穹世界配置'; }
  }
  if ($('tab-world')) $('tab-world').addEventListener('click', fillWorld);
  if ($('worldForm')) {
    $('worldForm').onsubmit = async (event) => {
      event.preventDefault();
      const saveBtn = $('worldSave');
      const note = $('worldNote');
      saveBtn.disabled = true;
      note.textContent = '正在测试连接天穹世界…';
      try {
        const key = $('worldKey').value.trim();
        const baseUrl = $('worldUrl').value.trim();
        const r = await api('/api/tianqiong', {
          ...(key ? { key } : {}),
          baseUrl,
          enabled: true,
          autoPlay: $('worldAutoPlay').getAttribute('aria-checked') === 'true',
          test: true,
        });
        $('worldKey').value = '';
        renderWorld(r);
        if (r.skills) renderSkills(r.skills);
        note.textContent = '连接成功，已保存。现在对话里或空闲时间它都能使用天穹世界了。';
      } catch (err) {
        note.textContent = `未保存：${err.message}`;
      } finally {
        saveBtn.disabled = false;
      }
    };
    $('worldEnabled').onclick = async () => {
      const btn = $('worldEnabled');
      const next = btn.getAttribute('aria-checked') !== 'true';
      if (next && !(worldView && worldView.hasKey) && !$('worldKey').value.trim()) {
        $('worldNote').textContent = '请先在下方填入 AI 密钥并点「测试并保存」。';
        $('worldKey').focus();
        return;
      }
      btn.disabled = true;
      try {
        const r = await api('/api/tianqiong', { enabled: next, test: false });
        renderWorld(r);
        if (r.skills) renderSkills(r.skills);
        $('worldNote').textContent = next ? '已启用天穹世界接入。' : '已暂停天穹世界接入（密钥已保留）。';
      } catch (err) {
        $('worldNote').textContent = err.message;
      } finally { btn.disabled = false; }
    };
    $('worldAutoPlay').onclick = async () => {
      const btn = $('worldAutoPlay');
      const next = btn.getAttribute('aria-checked') !== 'true';
      btn.disabled = true;
      try {
        const r = await api('/api/tianqiong', { autoPlay: next, test: false });
        renderWorld(r);
        $('worldNote').textContent = next ? '已开启：它空闲时会自主去天穹世界活动。' : '已关闭：仅在你和它对话时才去天穹世界。';
      } catch (err) {
        $('worldNote').textContent = err.message;
      } finally { btn.disabled = false; }
    };
    $('worldObserve').onclick = async () => {
      const btn = $('worldObserve');
      btn.disabled = true;
      $('worldNote').textContent = '正在获取最新世界观察…';
      try {
        renderWorld(await api('/api/tianqiong/observe', {}));
        $('worldNote').textContent = '已刷新最新观察。';
      } catch (err) {
        $('worldNote').textContent = err.message;
      } finally { btn.disabled = false; }
    };
    $('worldDisconnect').onclick = async () => {
      if (!confirm('解绑并清除已保存的天穹世界密钥？')) return;
      const btn = $('worldDisconnect');
      btn.disabled = true;
      try {
        const r = await api('/api/tianqiong/disconnect', {});
        renderWorld(r);
        if (r.skills) renderSkills(r.skills);
        $('worldNote').textContent = '已解绑天穹世界。';
      } catch (err) {
        $('worldNote').textContent = err.message;
      } finally { btn.disabled = false; }
    };
  }


  // 市场：skill 包 + MCP 服务器
  function renderMarketPacks(packs) {
    const box = $('marketPacks');
    if (!box) return;
    box.replaceChildren(...packs.map((p) => {
      const row = el('div', undefined, 'pref compact');
      const text = el('div', undefined, 'pref-text');
      text.append(el('b', p.name), el('p', p.desc, 'hint'));
      const sw = el('button', p.on ? '开' : '关', 'switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(p.on));
      sw.setAttribute('aria-label', p.name);
      sw.onclick = async () => {
        sw.disabled = true;
        try { renderMarketPacks((await api('/api/market/pack', { id: p.id, on: !p.on })).packs); } catch (err) { alert(err.message); sw.disabled = false; }
      };
      row.append(text, sw);
      return row;
    }));
  }
  function renderMarketMcps(mcps) {
    const box = $('marketMcps');
    if (!box) return;
    if (!mcps.length) { box.replaceChildren(el('p', '还没装 MCP 服务器，下方可以装', 'hint skill-empty')); return; }
    box.replaceChildren(...mcps.map((m) => {
      const row = el('div', undefined, 'pref compact');
      const text = el('div', undefined, 'pref-text');
      text.append(el('b', m.name), el('p', (m.tools ? '工具：' + m.tools.join('、') : '') + m.desc, 'hint'));
      const sw = el('button', m.on ? '开' : '关', 'switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(m.on));
      sw.setAttribute('aria-label', m.name);
      sw.onclick = async () => {
        sw.disabled = true;
        try { renderMarketMcps((await api('/api/market/mcp', { action: 'set', id: m.id, on: !m.on })).mcps); } catch (err) { alert(err.message); sw.disabled = false; }
      };
      const del = el('button', '删', 'ghost');
      del.type = 'button';
      del.onclick = async () => {
        if (!confirm('删掉 MCP「' + m.name + '」？')) return;
        try { renderMarketMcps((await api('/api/market/mcp', { action: 'remove', id: m.id })).mcps); } catch (err) { alert(err.message); }
      };
      row.append(text, sw, del);
      return row;
    }));
  }
  function renderMarketHub(list) {
    const box = $('hubList');
    if (!box) return;
    if (!list.length) { box.replaceChildren(el('p', '还没装 skill', 'hint skill-empty')); return; }
    box.replaceChildren(...list.map((h) => {
      const row = el('div', undefined, 'pref compact');
      const text = el('div', undefined, 'pref-text');
      text.append(el('b', h.name), el('p', h.desc || h.slug, 'hint'));
      const sw = el('button', h.on ? '开' : '关', 'switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(h.on));
      sw.setAttribute('aria-label', h.name);
      sw.onclick = async () => {
        sw.disabled = true;
        try { renderMarketHub((await api('/api/market/hub/set', { id: h.id, on: !h.on })).hub); } catch (err) { alert(err.message); sw.disabled = false; }
      };
      const del = el('button', '删', 'ghost');
      del.type = 'button';
      del.onclick = async () => {
        if (!confirm('删掉 skill「' + h.name + '」？')) return;
        try { renderMarketHub((await api('/api/market/hub/remove', { id: h.id })).hub); } catch (err) { alert(err.message); }
      };
      row.append(text, sw, del);
      return row;
    }));
  }

  function renderMarketRank(list, cat) {
    const box = $('hubRankList');
    if (!box) return;
    if (!list.length) { box.replaceChildren(el('p', '这个分类下还没有 skill', 'hint skill-empty')); return; }
    box.replaceChildren(...list.map((s) => {
      const row = el('div', undefined, 'pref compact');
      const text = el('div', undefined, 'pref-text');
      text.append(el('b', s.name), el('p', (s.description || '') + (s.category ? ' · ' + catLabel(s.category) : ''), 'hint'));
      const install = el('button', '装', 'switch');
      install.type = 'button';
      install.onclick = async () => {
        install.disabled = true;
        try {
          await api('/api/market/hub/install', { slug: s.slug });
          renderMarketHub((await api('/api/market/hub')).hub);
          box.replaceChildren(el('p', '装好了「' + s.name + '」，在下面开关启用', 'hint skill-empty'));
        } catch (err) { alert(err.message); install.disabled = false; }
      };
      row.append(text, install);
      return row;
    }));
  }

  // 分类名：接口给的英文 category 换成中文标签，顺序按常用程度排
  const RANK_CATS = [
    ['dev-programming', '编程'],
    ['design-media', '内容创作'],
    ['ai-agent', 'AI 智能体'],
    ['education', '学习教育'],
    ['knowledge-management', '知识管理'],
    ['business-ops', '商业运营'],
    ['it-ops-security', '运维安全'],
    ['life-service', '生活服务'],
    ['office-efficiency', '办公效率'],
    ['data-analysis', '数据分析'],
    ['professional', '专业服务'],
  ];
  // design-media 和 content-creation 都算「内容创作」，tab 只留一个
  const CONTENT_CATS = ['design-media', 'content-creation'];
  const catLabel = (c) => { if (!c) return '全部'; const hit = RANK_CATS.find(([k]) => k === c); if (hit) return hit[1]; if (CONTENT_CATS.includes(c)) return '内容创作'; return c.replace(/-/g, ' '); };
  const inCat = (s, cat) => !cat || s.category === cat || (cat === 'design-media' && CONTENT_CATS.includes(s.category));

  // 排行区：上面一排分类（全部/编程/内容创作…），下面是该分类的 skill，点分类就换
  async function loadMarketRank(type = 'hot', cat = '') {
    const tabs = $('hubRankTabs');
    const box = $('hubRankList');
    if (!box) return;
    try {
      const list = (await api('/api/market/hub/rankings?type=' + encodeURIComponent(type))).hub || [];
      const cats = ['', ...RANK_CATS.map(([k]) => k)];
      if (tabs) {
        tabs.replaceChildren(...cats.map((c) => {
          const b = el('button', catLabel(c) || '全部', 'ghost' + (c === cat ? ' on' : ''));
          b.type = 'button';
          b.dataset.cat = c;
          b.onclick = () => { tabs.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); loadMarketRank(type, c); };
          return b;
        }));
      }
      renderMarketRank(list.filter((s) => inCat(s, cat)), cat);
    } catch (err) { box.replaceChildren(el('p', '排行读不到：' + err.message, 'hint skill-empty')); }
  }

  function renderMcpRec(list) {
    const box = $('mcpRecList');
    if (!box) return;
    box.replaceChildren(...list.map((m) => {
      const row = el('div', undefined, 'pref compact');
      const text = el('div', undefined, 'pref-text');
      text.append(el('b', m.name), el('p', m.desc + (m.installed ? '（已装）' : ''), 'hint'));
      const install = el('button', m.installed ? '已装' : '装', m.installed ? 'ghost' : 'switch');
      install.type = 'button';
      install.disabled = !!m.installed;
      if (!m.installed) install.onclick = async () => {
        install.disabled = true;
        try {
          await api('/api/market/mcp', { action: 'add', id: m.id, name: m.name, command: m.command, args: m.args });
          renderMcpRec((await api('/api/market/mcp/catalog')).mcps);
          renderMarketMcps((await api('/api/market')).mcps);
        } catch (err) { alert(err.message); install.disabled = false; }
      };
      row.append(text, install);
      return row;
    }));
  }

  async function fillMarket() {
    try {
      const r = await (await fetch('/api/market')).json();
      renderMarketPacks(r.packs || []);
      renderMarketMcps(r.mcps || []);
      renderMarketHub(r.hub || []);
      renderMcpRec((await api('/api/market/mcp/catalog')).mcps || []);
      loadMarketRank('hot');
    } catch { $('marketMcps').replaceChildren(el('p', '读不到', 'hint skill-empty')); }
    const searchBtn = $('hubSearchBtn');
    if (searchBtn) searchBtn.onclick = async () => {
      const q = $('hubSearch').value.trim();
      if (!q) return;
      searchBtn.disabled = true;
      try {
        const r = await api('/api/market/hub/search', { q });
        const box = $('hubResults');
        const results = (r && r.hub && r.hub.results) || [];
        if (!results.length) { box.replaceChildren(el('p', '没搜到', 'hint skill-empty')); }
        else box.replaceChildren(...results.map((s) => {
          const row = el('div', undefined, 'pref compact');
          const text = el('div', undefined, 'pref-text');
          text.append(el('b', s.name), el('p', ((s.description || '') + '').slice(0, 80) + (s.category ? ' · ' + catLabel(s.category) : '') + ' · ' + s.slug, 'hint'));
          const install = el('button', '装', 'switch');
          install.type = 'button';
          install.onclick = async () => {
            install.disabled = true;
            try {
              await api('/api/market/hub/install', { slug: s.slug });
              renderMarketHub((await api('/api/market/hub')).hub);
              box.replaceChildren(el('p', '装好了「' + s.name + '」，在下面开关启用', 'hint skill-empty'));
            } catch (err) { alert(err.message); install.disabled = false; }
          };
          row.append(text, install);
          return row;
        }));
      } catch (err) { alert(err.message); }
      searchBtn.disabled = false;
    };
    const addBtn = $('mcpAddBtn');
    if (addBtn) addBtn.onclick = async () => {
      addBtn.disabled = true;
      const id = $('mcpId').value.trim();
      const name = $('mcpName').value.trim();
      const cmd = $('mcpCmd').value.trim();
      const args = $('mcpArgs').value.trim().split(/\s+/).filter(Boolean);
      if (!id || !cmd) { alert('id 和命令都要填'); addBtn.disabled = false; return; }
      try {
        const r = await api('/api/market/mcp', { action: 'add', id, name, command: cmd, args });
        renderMarketMcps(r.mcps || []);
        $('mcpId').value = ''; $('mcpName').value = ''; $('mcpCmd').value = ''; $('mcpArgs').value = '';
      } catch (err) { alert(err.message); }
      addBtn.disabled = false;
    };
  }

  prefsFills.push(fillSkills, fillWorld, fillPrompt, fillTireless, fillMarket);
}
