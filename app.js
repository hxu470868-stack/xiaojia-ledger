(() => {
  'use strict';

  const { categories, themes, labels, readSettings, dateKey, money, parseAmount, validDate, summarize,
    rank, csv, backup, readBackup, merge, validEntry } = window.Ledger;
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const previousStorageKey = 'xiaojia-ledger:single:v1';
  const storageKey = 'xiaojia-ledger:single:v2';
  const settingsKey = 'xiaojia-ledger:settings:v1';
  const host = window.LedgerHost;
  const getStored = key => host ? host.get(key) : localStorage.getItem(key);
  const writeStored = (key, value) => host ? host.write(key, value) : localStorage.setItem(key, value);
  const screen = $('#screen');
  const form = $('#expense-form');
  const dialog = $('#expense-dialog');
  const filePicker = $('#backup-file');
  let entries = [];
  let page = 'home';
  let month = dateKey().slice(0, 7);
  let periodMode = 'month';
  let reportMode = 'category';
  let direction = 'desc';
  let filter = { category: '', payment: '', tag: '' };
  let settings = readSettings();
  let editing = null;
  let storageError = '';
  let toastTimer;
  let localSaves = Promise.resolve();
  let viewing = '';
  let member = '';
  let members = [];
  let loginExpired = false;
  let editingAccount = '';
  const config = window.LedgerFamilyConfig;
  const family = !host && ['http:', 'https:'].includes(location.protocol) && window.LedgerFamily?.isConfigured(config)
    ? window.LedgerFamily.create({ config, scope: new URL('./', location.href).pathname,
      fetch: window.fetch.bind(window), get: getStored, put: writeStored, locks: navigator.locks,
      validEntry, notify: refreshFamily }) : null;

  function load() {
    const stored = getStored(storageKey) ?? getStored(previousStorageKey);
    return stored === null ? [] : readBackup(stored);
  }

  function loadSettings() {
    try { return readSettings(JSON.parse(getStored(settingsKey))); }
    catch { return readSettings(); }
  }

  async function saveSettings(changes) {
    const next = readSettings({ ...loadSettings(), ...changes });
    try {
      await writeStored(settingsKey, JSON.stringify(next));
      settings = next;
      applyAppearance();
      render();
      toast('设置已保存');
    } catch { toast('设备无法保存设置。'); }
  }

  function applyAppearance() {
    const [, main, accent] = themes[settings.theme] ?? ['自定义', settings.main, settings.accent];
    const blend = (color, end, weight) => `#${[1, 3, 5].map((offset, index) => Math.round(
      Number.parseInt(color.slice(offset, offset + 2), 16) * weight + end[index] * (1 - weight))
      .toString(16).padStart(2, '0')).join('')}`;
    const style = document.documentElement.style;
    style.setProperty('--green', blend(main, [18, 30, 26], .35));
    style.setProperty('--hero-start', blend(main, [255, 255, 255], .32));
    style.setProperty('--hero-end', blend(accent, [255, 255, 255], .18));
    style.setProperty('--mint', blend(main, [255, 255, 255], .19));
    style.setProperty('--paper', blend(main, [255, 255, 255], .065));
    $('#ledger-name').textContent = settings.name;
    document.title = settings.name;
    $('meta[name="theme-color"]').content = blend(main, [255, 255, 255], .065);
  }

  async function save(change) {
    if (member) {
      await family.update(member, change);
      void family.sync();
      return;
    }
    const transaction = async () => {
      // Read back the latest data before applying a change from this tab.
      const next = change(load());
      await writeStored(storageKey, backup(next));
      entries = next;
      storageError = '';
    };
    if (navigator.locks) await navigator.locks.request(storageKey, transaction);
    else {
      const pending = localSaves.then(transaction);
      localSaves = pending.catch(() => {});
      await pending;
    }
  }

  function toast(text = '') {
    const element = $('#toast');
    clearTimeout(toastTimer);
    element.textContent = text;
    element.hidden = !text;
    if (text) toastTimer = setTimeout(() => toast(), 3500);
  }

  function formError(text = '') {
    const element = $('#expense-error');
    element.textContent = text;
    element.hidden = !text;
  }

  const labelAmount = cents => `¥${money(cents)}`;
  const categoryName = key => settings.names[key] || categories[key][0];
  const dateLabel = date => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
  const scoped = () => member ? window.LedgerFamily.forMember(entries, viewing) : entries;
  const sorted = (list = scoped()) => [...list].sort((first, second) => second.date.localeCompare(first.date)
    || second.created - first.created);
  const personName = id => members.find(person => person.id === id)?.name || '家庭成员';

  function scopeTabs() {
    if (!member) return '';
    return `<div class="view-tabs member-tabs" aria-label="查看记账人">
      <button type="button" data-member="" aria-pressed="${viewing === ''}">全部</button>
      ${members.map(person => `<button type="button" data-member="${html(person.id)}" aria-pressed="${viewing === person.id}">
        ${html(person.id === member ? '我' : person.name)}</button>`).join('')}
    </div>`;
  }

  function categoryIcon(key) {
    const [, icon, color] = categories[key];
    return `<span class="category-icon ${color}" aria-hidden="true"><span class="character" style="--icon-position:${icon / 12 * 100}%"></span></span>`;
  }

  function totalCard(summary, yearly = false) {
    const label = `${month.slice(0, 4)}年${yearly ? '' : `${Number(month.slice(5))}月`}`;
    const periodLabel = yearly ? '年度支出' : month === dateKey().slice(0, 7) ? '本月支出' : '月度支出';
    return `<section class="hero" aria-label="${periodLabel}">
      <div class="hero-top"><h1>${periodLabel}</h1>
        <div class="month-controls" aria-label="选择${yearly ? '年份' : '月份'}">
          <button type="button" data-month="${yearly ? -12 : -1}" aria-label="${yearly ? '上一年' : '上个月'}" ${(yearly ? month.startsWith('0001') : month === '0001-01') ? 'disabled' : ''}>‹</button>
          <span>${label}</span>
          <button type="button" data-month="${yearly ? 12 : 1}" aria-label="${yearly ? '下一年' : '下个月'}" ${(yearly ? month.startsWith('9999') : month === '9999-12') ? 'disabled' : ''}>›</button>
        </div></div>
      <p class="balance"><span class="currency">¥</span><strong>${money(summary.total)}</strong></p>
      <div class="hero-foot"><span>${summary.count} 笔支出</span></div>
    </section>`;
  }

  function entryButton(item, showDate = false) {
    const info = [showDate ? dateLabel(item.date) : '', item.owner ? personName(item.owner) : '',
      item.payment, ...(item.tags ?? [])].filter(Boolean).join(' · ');
    return `<button type="button" class="entry" data-edit="${html(item.id)}" data-owner="${html(item.owner ?? '')}">
      ${categoryIcon(item.category)}<span class="entry-content"><span class="entry-title">${html(item.note || categoryName(item.category))}</span>
      <span class="entry-meta">${html(item.note ? [categoryName(item.category), info].filter(Boolean).join(' · ') : info)}</span></span>
      <span class="entry-money">${labelAmount(item.amount)}</span></button>`;
  }

  function transactions(current) {
    const days = new Map();
    for (const entry of current) {
      if (!days.has(entry.date)) days.set(entry.date, []);
      days.get(entry.date).push(entry);
    }
    const rows = [...days].map(([date, items]) => `<section class="card day">
      <h3 class="day-head"><span>${dateLabel(date)}</span><span>${labelAmount(items.reduce((sum, item) => sum + item.amount, 0))}</span></h3>
      ${items.map(item => entryButton(item)).join('')}
    </section>`).join('');
    return rows || '<section class="card empty"><strong>没有符合条件的支出</strong></section>';
  }

  function select(options, value, empty = '') {
    return (empty ? `<option value="">${html(empty)}</option>` : '') + options.map(([key, name]) =>
      `<option value="${html(key)}" ${key === value ? 'selected' : ''}>${html(name)}</option>`).join('');
  }

  const knownPayments = () => [...new Set([...settings.payments, ...entries.map(entry => entry.payment).filter(Boolean)])];
  const knownTags = () => [...new Set([...settings.tags, ...entries.flatMap(entry => entry.tags ?? [])])];
  const named = value => [value, value];

  function distribution(summary, sorting = 'desc') {
    if (!summary.total) return '<p class="muted">这个期间还没有支出。</p>';
    const rows = rank(summary.byCategory, sorting);
    let offset = 0;
    const arcs = rows.map(([key, amount], index) => {
      const start = offset;
      offset += amount;
      const end = index === rows.length - 1 ? 100 : offset / summary.total * 100;
      return `${categories[key][3]} ${start / summary.total * 100}% ${end}%`;
    });
    return `<div class="distribution"><div class="expense-ring" style="--slices:${arcs.join(',')}" aria-hidden="true">
      <span>合计<strong>${labelAmount(summary.total)}</strong></span></div>
      <div class="legend">${rows.map(([key, amount]) => `<div class="legend-row" data-rank="${key}">
        <i style="--swatch:${categories[key][3]}" aria-hidden="true"></i><span>${html(categoryName(key))}</span>
        <strong>${labelAmount(amount)}</strong><small>${(amount / summary.total * 100).toFixed(1)}%</small></div>`).join('')}</div></div>`;
  }

  function home() {
    const current = sorted().filter(entry => entry.date.startsWith(month));
    const summary = summarize(current, month);
    return `${totalCard(summary)}
      ${settings.quick.length ? `<section class="card home-card"><h2>快捷记账</h2><div class="shortcuts">${settings.quick.map(key =>
        `<button type="button" data-quick="${key}">${categoryIcon(key)}<span>${html(categoryName(key))}</span></button>`).join('')}</div></section>` : ''}
      ${settings.showPayments ? `<section class="card home-card"><h2>支付方式支出</h2><div class="payment-strip">${knownPayments().map(name =>
        `<button type="button" data-pay-view="${html(name)}"><span>${html(name)}</span><strong>${labelAmount(summary.byPayment[name] ?? 0)}</strong></button>`).join('') || '<p class="muted">记账时可以选择支付方式。</p>'}</div></section>` : ''}
      ${settings.showDistribution ? `<section class="card home-card"><div class="section-head"><h2>支出分布</h2><button class="soft" data-go="stats">查看统计</button></div>${distribution(summary)}</section>` : ''}
      <div class="section-head"><h2>最近支出</h2><button class="soft" data-go="book">全部账单</button></div>${transactions(current.slice(0, 5))}`;
  }

  function book() {
    const current = sorted().filter(entry => entry.date.startsWith(month));
    const matched = current.filter(entry => (!filter.category || entry.category === filter.category)
      && (!filter.payment || entry.payment === filter.payment) && (!filter.tag || entry.tags?.includes(filter.tag)));
    return `${totalCard(summarize(matched, month))}<div class="section-head"><h2>账单明细</h2></div>
      <div class="statement-filters">
        <select data-filter="category" aria-label="筛选分类">${select(Object.keys(categories).map(key => [key, categoryName(key)]), filter.category, '全部分类')}</select>
        <select data-filter="payment" aria-label="筛选支付方式">${select(knownPayments().map(named), filter.payment, '全部支付方式')}</select>
        <select data-filter="tag" aria-label="筛选标签">${select(knownTags().map(named), filter.tag, '全部标签')}</select>
      </div>${transactions(matched)}`;
  }

  function stats() {
    const yearly = periodMode === 'year';
    const period = yearly ? month.slice(0, 4) : month;
    const summary = summarize(scoped(), period);
    let content;
    if (reportMode === 'entry') {
      const rows = sorted().filter(entry => entry.date.startsWith(period)).sort((a, b) => direction === 'asc' ? a.amount - b.amount : b.amount - a.amount);
      content = rows.map(item => entryButton(item, true)).join('') || '<p class="muted">这个期间还没有支出。</p>';
    } else if (reportMode === 'months') {
      content = rank(summary.byMonth, direction).map(([key, total]) => `<div class="month-rank" data-rank="${key}">
        <span>${Number(key.slice(5))} 月</span><progress max="${summary.total}" value="${total}" aria-label="${Number(key.slice(5))} 月支出占比"></progress><strong>${labelAmount(total)}</strong></div>`).join('') || '<p class="muted">这个期间还没有支出。</p>';
    } else content = distribution(summary, direction);
    return `<div class="view-tabs" aria-label="统计周期"><button data-period="month" aria-pressed="${!yearly}">月消费</button>
      <button data-period="year" aria-pressed="${yearly}">年消费</button></div>${totalCard(summary, yearly)}
      <div class="section-head"><h2>支出排行</h2></div><div class="report-tools">
        <select id="report-mode" aria-label="排行方式">${select([['category', '按分类'], ['entry', '按单笔'], ...(yearly ? [['months', '按月份']] : [])], reportMode)}</select>
        <select id="amount-sort" aria-label="按金额排序">${select([['desc', '金额从高到低'], ['asc', '金额从低到高']], direction)}</select>
      </div><section class="card details">${content}</section>`;
  }

  function settingsPage() {
    return `<h1 class="page-title">设置</h1>
      ${family ? familySettings() : ''}
      <section class="card settings-card"><h2>账本名称</h2>
        <form data-settings="name"><label>显示名称<input name="name" maxlength="24" required value="${html(settings.name)}"></label><button class="soft">保存名称</button></form>
      </section>
      <section class="card settings-card"><h2>主题颜色</h2>
        <div class="theme-options">${Object.entries(themes).map(([key, [title, main, accent]]) =>
          `<button type="button" data-theme="${key}" class="theme-choice" aria-pressed="${settings.theme === key}"><span class="theme-sample" style="--sample:${main};--sample-accent:${accent}"></span>${title}</button>`).join('')}</div>
        <form data-settings="theme"><div class="color-fields"><label>主色<input type="color" name="main" value="${settings.main}"></label>
          <label>点缀色<input type="color" name="accent" value="${settings.accent}"></label></div><button class="soft">应用自定义颜色</button></form>
      </section>
      <details class="card settings-card"><summary>分类与快捷入口</summary>
        <form data-settings="categories">${Object.entries(categories).map(([key]) => `<div class="category-settings">
          <label>${categories[key][0]}<input name="name_${key}" maxlength="12" value="${html(categoryName(key))}"></label>
          <label class="check"><input name="quick" type="checkbox" value="${key}" ${settings.quick.includes(key) ? 'checked' : ''}>首页快捷</label></div>`).join('')}
        <button class="soft">保存分类</button></form>
      </details>
      <details class="card settings-card"><summary>首页布局</summary><form data-settings="layout">
        <label class="check"><input name="showPayments" type="checkbox" ${settings.showPayments ? 'checked' : ''}>显示支付方式支出</label>
        <label class="check"><input name="showDistribution" type="checkbox" ${settings.showDistribution ? 'checked' : ''}>显示支出分布</label>
        <button class="soft">保存布局</button></form></details>
      <details class="card settings-card"><summary>支付方式与标签</summary><form data-settings="options">
        <label>支付方式<input name="payments" maxlength="250" value="${html(settings.payments.join('，'))}"></label>
        <label>常用标签<input name="tags" maxlength="275" placeholder="例如 固定支出，旅行" value="${html(settings.tags.join('，'))}"></label>
        <p>用逗号分隔。记账时可选支付方式，也可加上标签。</p><button class="soft">保存</button></form></details>
      <section class="card settings-card"><h2>导出和备份</h2>
        <p>${member ? 'CSV 按所选记账人导出。下载和导入的 JSON 备份归到当前账号。'
          : '账单保存在本设备。清理浏览器数据或换手机前，先下载备份。'}</p>
        <button type="button" class="soft" data-action="export-csv">导出 CSV 表格</button>
        <button type="button" class="soft" data-action="backup">下载账本备份</button>
        <button type="button" class="soft" data-action="import">导入账本备份</button>
      </section>
      ${host || location.protocol === 'file:' || matchMedia('(display-mode: standalone)').matches || navigator.standalone ? '' :
        '<section class="card settings-card"><h2>添加到 iPhone 主屏幕</h2><p>在 Safari 的共享菜单中选择「添加到主屏幕」，再从桌面图标打开账本。</p></section>'}`;
  }

  function familySettings() {
    let localCount = 0;
    try { localCount = load().length; } catch {}
    return `<section class="card settings-card family-card"><h2>家庭同步</h2>
      ${member ? `<p>当前账号 <strong>${html(personName(member))}</strong></p><p id="family-status" role="status"></p>
        <div class="family-actions"><button type="button" class="soft" data-action="sync">立即同步</button>
        <button type="button" class="soft" data-action="sign-out">退出登录</button></div>
        ${localCount ? `<button type="button" class="soft" data-action="migrate">将本机 ${localCount} 笔旧账导入我的账本</button>` : ''}`
        : '<p>两台手机各用自己的账号，登录后可一起看账，也可按记账人查看。</p>'}
      ${!member || loginExpired ? `<form data-family-login>
        <label>邮箱<input name="email" type="email" autocomplete="username" required></label>
        <label>密码<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary">${member ? '重新登录' : '登录家庭账本'}</button>
        <p class="error" role="alert" hidden></p>
      </form>` : ''}
    </section>`;
  }

  function updateFamilyStatus() {
    const line = $('#family-status');
    if (!line || !member) return;
    const { running, problem, lastSync } = family.status();
    const pending = family.pending();
    const when = lastSync ? new Date(lastSync).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
    line.textContent = [running ? '同步中…' : problem || (when ? `上次同步 ${when}` : '等待同步'),
      pending ? `${pending} 笔待同步` : ''].filter(Boolean).join(' · ');
    $('[data-action="sync"]').disabled = running;
  }

  function render() {
    screen.innerHTML = `${storageError ? `<p class="storage-error" role="alert">${html(storageError)}</p>` : ''}${page === 'settings' ? '' : scopeTabs()}${({ home, book, stats, settings: settingsPage })[page]()}`;
    updateFamilyStatus();
    for (const button of all('[data-page]')) {
      if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
  }

  function openExpense(entry = null, preferred = '') {
    editing = entry;
    editingAccount = member;
    const readOnly = Boolean(entry?.owner && entry.owner !== member);
    form.reset();
    $('#category-options').innerHTML = Object.keys(categories).map(key =>
      `<label><input type="radio" name="category" value="${key}">${categoryIcon(key)}${html(categoryName(key))}</label>`).join('');
    $('#expense-payment').innerHTML = select(knownPayments().map(named), entry?.payment ?? '', '未选择');
    $('#tag-suggestions').innerHTML = knownTags().map(tag => `<option value="${html(tag)}"></option>`).join('');
    $('#expense-details').open = Boolean(entry?.payment || entry?.tags?.length);
    form.elements.amount.value = entry ? (entry.amount / 100).toFixed(2) : '';
    form.elements.date.value = entry?.date ?? dateKey();
    form.elements.note.value = entry?.note ?? '';
    form.elements.tags.value = entry?.tags?.join('，') ?? '';
    form.elements.category.value = entry?.category ?? preferred;
    $('#form-title').textContent = readOnly ? `${personName(entry.owner)}的支出` : entry ? '修改支出' : '记一笔';
    form.querySelectorAll('input, select').forEach(field => { field.disabled = readOnly; });
    $('#keypad').hidden = readOnly;
    form.querySelector('.save-row').hidden = readOnly;
    $('#delete-expense').hidden = !entry || readOnly;
    formError();
    dialog.showModal();
    if (readOnly) $('#close-expense').focus();
    else {
      form.elements.amount.focus();
      if (entry) form.elements.amount.select();
    }
  }

  function newId() {
    return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
      value => value.toString(16).padStart(2, '0')).join('');
  }

  function download(content, name, type) {
    if (host) {
      host.exportFile(name, content).catch(() => toast('文件未保存。'));
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  $('#keypad').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'].map(key =>
    `<button type="button" data-digit="${key}" ${key === 'back' ? 'aria-label="退格"' : ''}>${key === 'back' ? '⌫' : key}</button>`).join('');
  $('#keypad').addEventListener('click', event => {
    const key = event.target.closest('[data-digit]')?.dataset.digit;
    if (!key) return;
    const input = form.elements.amount;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    const from = key === 'back' && start === end ? Math.max(0, start - 1) : start;
    const inserted = key === 'back' ? '' : key;
    const next = input.value.slice(0, from) + inserted + input.value.slice(end);
    if (/^\d{0,6}(?:\.\d{0,2})?$/.test(next)) {
      input.value = next;
      input.setSelectionRange(from + inserted.length, from + inserted.length);
    }
  });
  all('[data-page]').forEach(button => button.addEventListener('click', () => { page = button.dataset.page; render(); }));
  $('#new-expense').addEventListener('click', () => openExpense());
  $('#close-expense').addEventListener('click', () => dialog.close());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (editingAccount !== member || (editing?.owner && editing.owner !== member)) return;
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled) return;
    const amount = parseAmount(form.elements.amount.value.normalize('NFKC').trim().replace(',', '.'));
    const category = form.elements.category.value;
    const date = form.elements.date.value;
    if (!amount || !category || !validDate(date)) {
      formError(!amount ? '请输入 ¥0.01 至 ¥999,999.99 的金额，最多两位小数。'
        : !category ? '请选择支出分类。' : '请选择有效日期。');
      return;
    }
    const previous = editing;
    const now = Math.max(Date.now(), (previous?.updated ?? 0) + 1);
    const payment = form.elements.payment.value;
    const tags = labels(form.elements.tags.value, 8, 16);
    const item = { id: previous?.id ?? newId(), amount, category, date, note: form.elements.note.value.trim(),
      created: previous?.created ?? now, updated: now, ...(payment ? { payment } : {}), ...(tags.length ? { tags } : {}) };
    button.disabled = true;
    try {
      await save(current => [...current.filter(entry => entry.id !== item.id), item]);
      month = date.slice(0, 7);
      if (viewing && viewing !== member) viewing = member;
      if (page !== 'book') page = 'home';
      dialog.close();
      render();
      toast('支出已保存');
    } catch { formError('保存失败。请检查浏览器是否允许本地储存，以及设备空间是否充足。'); }
    finally { button.disabled = false; }
  });

  $('#delete-expense').addEventListener('click', async () => {
    const item = editing;
    if (!item || editingAccount !== member || (item.owner && item.owner !== member)) return;
    try {
      if (!(host ? await host.confirmDelete() : confirm('删除这笔支出？'))) return;
      await save(current => current.filter(entry => entry.id !== item.id));
      dialog.close();
      render();
      toast('支出已删除');
    } catch { formError('删除未保存，请稍后重试。'); }
  });

  screen.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { month: shift, edit, action, quick, go, payView, period, theme } = button.dataset;
    if (button.hasAttribute('data-member')) {
      viewing = button.dataset.member;
      render();
    } else if (shift) {
      const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + Number(shift);
      month = `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`;
      render();
    } else if (edit) {
      const item = entries.find(entry => entry.id === edit && (entry.owner ?? '') === button.dataset.owner);
      if (item) openExpense(item);
    } else if (quick) {
      openExpense(null, quick);
    } else if (go || payView) {
      page = go || 'book';
      if (page === 'book') filter = { category: '', payment: payView ?? '', tag: '' };
      render();
    } else if (period) {
      periodMode = period;
      if (periodMode === 'month' && reportMode === 'months') reportMode = 'category';
      render();
    } else if (theme) {
      saveSettings({ theme });
    } else if (action === 'export-csv') {
      download(csv(sorted(), settings.names), `小家账本-${dateKey()}.csv`, 'text/csv;charset=utf-8');
    } else if (action === 'backup') {
      const own = member ? window.LedgerFamily.forMember(entries, member).map(({ owner, ...entry }) => entry) : entries;
      download(backup(sorted(own), settings), `小家账本备份-${dateKey()}.json`, 'application/json');
    } else if (action === 'import') {
      if (host) void importBackup(() => host.importFile());
      else filePicker.click();
    } else if (action === 'sync') {
      void family.sync();
    } else if (action === 'sign-out') {
      if (!family.pending() || confirm('还有账单待同步，退出后会留在本机，下次登录原账号可继续同步。现在退出？')) {
        void family.signOut().catch(() => toast('退出失败，请检查本地储存。'));
      }
    } else if (action === 'migrate') {
      void migrateLocal(button);
    }
  });

  screen.addEventListener('change', event => {
    const { id, value, dataset } = event.target;
    if (id === 'amount-sort') direction = value;
    else if (id === 'report-mode') reportMode = value;
    else if (dataset.filter) filter[dataset.filter] = value;
    else return;
    render();
  });

  screen.addEventListener('submit', event => {
    if (event.target.hasAttribute('data-family-login')) {
      event.preventDefault();
      void loginFamily(event.target);
      return;
    }
    const section = event.target.dataset.settings;
    if (!section) return;
    event.preventDefault();
    const values = new FormData(event.target);
    if (section === 'name') saveSettings({ name: values.get('name') });
    if (section === 'theme') saveSettings({ theme: 'custom', main: values.get('main'), accent: values.get('accent') });
    if (section === 'categories') {
      const quick = values.getAll('quick');
      if (quick.length > 8) { toast('首页最多显示 8 个快捷分类'); return; }
      saveSettings({ quick, names: Object.fromEntries(Object.keys(categories).map(key => [key, values.get(`name_${key}`)])) });
    }
    if (section === 'layout') saveSettings({ showPayments: values.has('showPayments'), showDistribution: values.has('showDistribution') });
    if (section === 'options') saveSettings({ payments: values.get('payments'), tags: values.get('tags') });
  });

  filePicker.addEventListener('change', async () => {
    const [file] = filePicker.files;
    filePicker.value = '';
    if (!file) return;
    await importBackup(() => {
      if (file.size > 8 * 1024 * 1024) throw new Error();
      return file.text();
    });
  });

  async function importBackup(readFile) {
    const account = member;
    let incoming;
    let preferences;
    try {
      const text = await readFile();
      if (text === null) return;
      incoming = readBackup(text);
      preferences = JSON.parse(text).settings;
    } catch { toast('无法读取备份，请选择小家账本导出的 JSON 文件。'); return; }
    try {
      if (member !== account) throw new Error('账号已切换');
      await save(current => merge(current, incoming));
      if (preferences && getStored(settingsKey) === null) {
        await saveSettings(readSettings(preferences));
      }
      render();
      toast('已导入备份，重复账单只保留一份');
    } catch { toast('设备无法保存导入的账单。'); }
  }

  async function migrateLocal(button) {
    if (!confirm('把本机旧账归到当前账号，并同步给另一位家庭成员？')) return;
    button.disabled = true;
    try {
      const local = load();
      await family.update(member, current => {
        const existing = new Set(current.map(entry => entry.id));
        return [...current, ...local.filter(entry => !existing.has(entry.id))];
      }, { onlyNew: true });
      void family.sync();
      toast('旧账已加入当前账号');
    } catch { toast('旧账未导入，请检查本机账本后重试。'); }
    finally { button.disabled = false; }
  }

  async function loginFamily(loginForm) {
    const button = loginForm.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const error = loginForm.querySelector('[role="alert"]');
    error.hidden = true;
    try {
      await family.signIn(loginForm.elements.email.value.trim(), loginForm.elements.password.value);
      loginForm.reset();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally { button.disabled = false; }
  }

  function refreshFamily() {
    try {
      const account = family?.user() ?? '';
      const people = family?.members() ?? [];
      const expired = family?.status().expired ?? false;
      const allEntries = account ? family.entries() : load();
      const accountChanged = member !== account;
      const controlsChanged = accountChanged || loginExpired !== expired || JSON.stringify(members) !== JSON.stringify(people);
      const dataChanged = JSON.stringify(entries) !== JSON.stringify(allEntries);
      const hadError = Boolean(storageError);
      entries = allEntries;
      storageError = '';
      loginExpired = expired;
      member = account;
      members = people;
      if (accountChanged) {
        viewing = '';
        if (dialog.open) dialog.close();
      } else if (viewing && !members.some(person => person.id === viewing)) viewing = '';
      if (controlsChanged || hadError || (dataChanged && page !== 'settings')) render();
      else updateFamilyStatus();
    } catch {
      storageError = '暂时无法读取设备账本，请检查浏览器的本地储存设置。';
      render();
    }
  }

  function refresh() {
    if (family) { refreshFamily(); render(); return; }
    try { entries = load(); storageError = ''; }
    catch { storageError = '暂时无法读取设备账本，请检查浏览器的本地储存设置。'; }
    render();
  }

  window.addEventListener('storage', event => {
    if (family?.handles(event.key)) { refreshFamily(); return; }
    if (event.key === settingsKey || event.key === null) { settings = loadSettings(); applyAppearance(); }
    if ([storageKey, previousStorageKey, settingsKey, null].includes(event.key)) refresh();
  });
  settings = loadSettings();
  applyAppearance();
  refresh();
  if (family) {
    const sync = () => {
      if (!document.hidden && family.user() && !family.status().expired) void family.sync();
    };
    window.addEventListener('online', sync);
    window.addEventListener('pageshow', sync);
    document.addEventListener('visibilitychange', sync);
    setInterval(sync, 30000);
    sync();
  }
  if (!host && ['https:', 'http:'].includes(location.protocol)) {
    const manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = './manifest.webmanifest';
    document.head.append(manifest);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(registration => {
      const showUpdate = () => { if (registration.waiting) $('#app-update').hidden = false; };
      showUpdate();
      registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', showUpdate));
      $('#app-update').addEventListener('click', () => {
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
        registration.waiting?.postMessage('activate');
      });
    }).catch(() => {});
  }
})();
