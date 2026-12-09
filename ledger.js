(() => {
  'use strict';

  const categories = Object.freeze({
    food: ['餐饮', 0, 'peach', '#dc927c'], groceries: ['买菜', 1, 'green', '#7aa37f'],
    transport: ['交通', 2, 'blue', '#7aa4c3'], home: ['居家', 3, 'gold', '#cc9e66'],
    shopping: ['购物', 4, 'pink', '#bf87ad'], health: ['健康', 5, 'rose', '#cc7b84'],
    fun: ['娱乐', 6, 'violet', '#a18cc5'], other: ['其他', 7, 'gray', '#849a91'],
    housing: ['住房账单', 8, 'green', '#509c8b'], snacks: ['零食账单', 9, 'peach', '#d5a253'],
    clothing: ['服饰', 10, 'pink', '#d68fa8'], education: ['教育', 11, 'violet', '#766fac'],
    digital: ['数码', 12, 'blue', '#658fa4'],
  });
  const themes = Object.freeze({
    mint: ['薄荷绿', '#65a890', '#edaa9d'], peach: ['蜜桃粉', '#cf839a', '#70a799'],
    blue: ['雾霁蓝', '#729dbd', '#e4b46c'], lilac: ['丁香紫', '#9c86bb', '#ecad8a'],
  });
  const defaultPayments = ['微信', '支付宝', '现金', '银行卡'];
  const defaultQuick = ['food', 'groceries', 'snacks', 'transport', 'home', 'housing'];
  const isCategory = key => typeof key === 'string' && Object.prototype.hasOwnProperty.call(categories, key);
  const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
  const color = (value, fallback) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;

  function labels(value, limit, max = 20) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、\n]/) : [];
    return [...new Set(list.map(label => clean(label, max)).filter(Boolean))].slice(0, limit);
  }

  function readSettings(value = {}) {
    const names = {};
    for (const key of Object.keys(categories)) {
      const name = clean(value?.names?.[key], 12);
      if (name) names[key] = name;
    }
    return {
      name: clean(value?.name, 24) || '小家账本',
      theme: value?.theme === 'custom' || Object.prototype.hasOwnProperty.call(themes, value?.theme) ? value.theme : 'mint',
      main: color(value?.main, themes.mint[1]), accent: color(value?.accent, themes.mint[2]), names,
      payments: labels(value?.payments ?? defaultPayments, 12), tags: labels(value?.tags, 16, 16),
      quick: Array.isArray(value?.quick) ? [...new Set(value.quick.filter(isCategory))].slice(0, 8) : [...defaultQuick],
      showPayments: value?.showPayments !== false, showDistribution: value?.showDistribution !== false,
    };
  }

  const number = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = cents => number.format(cents / 100);
  const dateKey = (date = new Date()) => [String(date.getFullYear()).padStart(4, '0'),
    ...[date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0'))].join('-');

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
    const date = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function parseAmount(value) {
    if (!/^(?:\d{1,6}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
    const [yuan, cents = ''] = value.split('.');
    const amount = Number(yuan) * 100 + Number(cents.padEnd(2, '0'));
    return amount > 0 ? amount : null;
  }

  function summarize(entries, period) {
    const result = { total: 0, byCategory: {}, byMonth: {}, byPayment: Object.create(null), count: 0 };
    for (const entry of entries) {
      if (!entry.date.startsWith(period)) continue;
      result.total += entry.amount;
      result.count += 1;
      result.byCategory[entry.category] = (result.byCategory[entry.category] ?? 0) + entry.amount;
      const month = entry.date.slice(0, 7);
      result.byMonth[month] = (result.byMonth[month] ?? 0) + entry.amount;
      if (entry.payment) result.byPayment[entry.payment] = (result.byPayment[entry.payment] ?? 0) + entry.amount;
    }
    return result;
  }

  function rank(totals, direction) {
    return Object.entries(totals).sort(([firstKey, first], [secondKey, second]) =>
      (direction === 'asc' ? first - second : second - first) || firstKey.localeCompare(secondKey));
  }

  function csv(entries, names = {}) {
    const cell = value => {
      const text = String(value);
      const escaped = /^[\t\r\n]|^\s*[=+@\-]/u.test(text) ? `'${text}` : text;
      return `"${escaped.replaceAll('"', '""')}"`;
    };
    const rows = [['日期', '金额（元）', '分类', '备注', '支付方式', '标签'], ...entries.map(entry => [
      entry.date, (entry.amount / 100).toFixed(2), names[entry.category] || categories[entry.category][0], entry.note,
      entry.payment ?? '', entry.tags?.join('、') ?? '',
    ])];
    return `\ufeff${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
  }

  function validEntry(entry) {
    return entry && typeof entry.id === 'string' && /^[a-z0-9-]{16,72}$/i.test(entry.id)
      && Number.isSafeInteger(entry.amount) && entry.amount > 0 && entry.amount <= 99999999
      && isCategory(entry.category) && validDate(entry.date)
      && typeof entry.note === 'string' && entry.note.length <= 200
      && (entry.payment === undefined || (typeof entry.payment === 'string' && entry.payment.length <= 20))
      && (entry.tags === undefined || (Array.isArray(entry.tags) && entry.tags.length <= 8
        && entry.tags.every(tag => typeof tag === 'string' && tag.length <= 16)))
      && Number.isSafeInteger(entry.created) && entry.created > 0
      && Number.isSafeInteger(entry.updated) && entry.updated >= entry.created;
  }

  function readBackup(text) {
    const data = JSON.parse(text);
    if (data?.app !== 'xiaojia-ledger' || ![1, 2].includes(data.version) || !Array.isArray(data.entries)
      || !data.entries.every(validEntry) || new Set(data.entries.map(entry => entry.id)).size !== data.entries.length) {
      throw new Error('备份格式有误。');
    }
    return data.entries.map(({ id, amount, date, category, note, created, updated, payment, tags }) =>
      ({ id, amount, date, category, note, created, updated, ...(payment ? { payment } : {}), ...(tags?.length ? { tags } : {}) }));
  }

  function backup(entries, settings) {
    return JSON.stringify({ app: 'xiaojia-ledger', version: 2, entries, ...(settings ? { settings } : {}) }, null, 2);
  }

  function merge(current, incoming) {
    const combined = new Map(current.map(entry => [entry.id, entry]));
    for (const entry of incoming) {
      const existing = combined.get(entry.id);
      if (!existing || entry.updated > existing.updated) combined.set(entry.id, entry);
    }
    return [...combined.values()];
  }

  const ledger = { categories, themes, labels, readSettings, money, dateKey, parseAmount, validDate, validEntry, summarize, rank, csv, backup, readBackup, merge };
  if (typeof module === 'object' && module.exports) module.exports = ledger;
  else window.Ledger = ledger;
})();
