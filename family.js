(() => {
  'use strict';

  function isConfigured(config) {
    return /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config?.url)
      && /^sb_publishable_[a-z0-9_-]+$/i.test(config?.key);
  }

  const forMember = (entries, member) => member ? entries.filter(entry => entry.owner === member) : entries;
  const later = (row, previous) => !previous || row.stamp > previous.stamp
    || (row.stamp === previous.stamp && row.change_id > previous.change_id);

  function create({ config, scope, fetch, get, put, locks, validEntry, notify = () => {} }) {
    const url = config.url.replace(/\/$/, '');
    const prefix = `xiaojia-ledger:family:v1:${url}:${scope}:`;
    const sessionKey = prefix + 'session';
    let networkTask = Promise.resolve();
    let stateTask = Promise.resolve();
    let running;
    let problem = '';
    let expired = false;
    const read = (key, fallback) => JSON.parse(get(key)) ?? fallback;
    const write = (key, value) => put(key, JSON.stringify(value));
    const session = () => read(sessionKey, null);
    const user = () => session()?.id ?? '';
    const state = id => id ? read(prefix + id, { rows: [], pending: [], members: [], lastSync: 0 })
      : { rows: [], pending: [], members: [], lastSync: 0 };
    const serialize = (type, work) => {
      if (locks) return locks.request(prefix + 'lock:' + type, work);
      const pending = (type === 'network' ? networkTask : stateTask).then(work);
      if (type === 'network') networkTask = pending.catch(() => {});
      else stateTask = pending.catch(() => {});
      return pending;
    };

    function visible(data, id) {
      const rows = new Map(data.rows.map(row => [row.member_id + ':' + row.entry_id, row]));
      for (const row of data.pending) {
        const key = id + ':' + row.entry_id;
        if (later(row, rows.get(key))) rows.set(key, { ...row, member_id: id });
      }
      return [...rows.values()].filter(row => row.body?.id === row.entry_id && validEntry(row.body))
        .map(({ body, member_id }) => ({ ...body, owner: member_id }));
    }

    async function request(endpoint, { method = 'GET', body, token } = {}) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(url + endpoint, {
          method, cache: 'no-store', signal: controller.signal,
          headers: { apikey: config.key, ...(token ? { Authorization: 'Bearer ' + token } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
        return response.status === 204 ? null : await response.json();
      } finally { clearTimeout(timeout); }
    }

    function saveSession(data) {
      if (!data?.user?.id || !data.access_token || !data.refresh_token) throw new Error('账号会话无效');
      const current = { id: data.user.id, email: data.user.email, access: data.access_token,
        refresh: data.refresh_token, until: Date.now() + Number(data.expires_in) * 1000 };
      write(sessionKey, current);
      return current;
    }

    async function credentials(current, force = false) {
      if (!force && current.until > Date.now() + 60000) return current;
      try {
        const data = await request('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST', body: { refresh_token: current.refresh },
        });
        if (data?.user?.id !== current.id || user() !== current.id) throw new Error('登录账号已切换');
        return saveSession(data);
      } catch (error) {
        expired = [400, 401, 403].includes(error.status);
        throw error;
      }
    }

    const membersEndpoint = '/rest/v1/family_ledger_members?select=id,name&order=seat';
    const membersFor = token => request(membersEndpoint, { token });

    async function signIn(email, password) {
      await serialize('network', async () => {
        let data;
        try {
          data = await request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
        } catch (error) {
          if ([400, 401, 403].includes(error.status)) throw new Error('登录失败，请核对邮箱和密码。');
          throw new Error('连不上同步服务，请检查网络和 Supabase 配置。');
        }
        let members;
        try { members = await membersFor(data.access_token); }
        catch { throw new Error('无法读取家庭成员，请检查 Supabase 是否已运行初始化 SQL。'); }
        if (!members.some(member => member.id === data.user?.id)) throw new Error('这个账号还没有加入家庭账本。');
        await serialize('state', () => {
          const id = data.user.id;
          write(prefix + id, { ...state(id), members });
          saveSession(data);
        });
        problem = '';
        expired = false;
      });
      notify();
      return sync();
    }

    async function signOut() {
      await serialize('network', async () => {
        const current = session();
        await serialize('state', () => write(sessionKey, null));
        problem = '';
        expired = false;
        notify();
        if (current) await request('/auth/v1/logout?scope=local', { method: 'POST', token: current.access }).catch(() => {});
      });
    }

    async function update(expectedOwner, change, { onlyNew = false } = {}) {
      await serialize('state', () => {
        if (!expectedOwner || user() !== expectedOwner) throw new Error('账号已切换');
        const data = state(expectedOwner);
        const original = forMember(visible(data, expectedOwner), expectedOwner).map(({ owner, ...entry }) => entry);
        const next = change(original);
        if (!next.every(validEntry)) throw new Error('账单格式有误');
        const before = new Map(original.map(entry => [entry.id, entry]));
        const after = new Map(next.map(entry => [entry.id, entry]));
        const known = new Map(data.rows.filter(row => row.member_id === expectedOwner).map(row => [row.entry_id, row]));
        const pending = new Map(data.pending.map(row => [row.entry_id, row]));
        for (const id of new Set([...before.keys(), ...after.keys()])) {
          if (before.get(id) === after.get(id)) continue;
          if (onlyNew && (known.has(id) || pending.has(id))) continue;
          const stamp = Math.max(Date.now(), (known.get(id)?.stamp ?? 0) + 1, (pending.get(id)?.stamp ?? 0) + 1);
          pending.set(id, { entry_id: id, body: after.get(id) ?? null, stamp,
            change_id: globalThis.crypto.randomUUID(), ...(onlyNew ? { insert_only: true } : {}) });
        }
        write(prefix + expectedOwner, { ...data, pending: [...pending.values()] });
      });
      notify();
    }

    async function exchange(id, current, outgoing) {
      const token = current.access;
      const batchSize = 250;
      for (let offset = 0; offset < outgoing.length; offset += batchSize) {
        await request('/rest/v1/rpc/family_ledger_apply', { method: 'POST', token,
          body: { changes: outgoing.slice(offset, offset + batchSize) } });
      }
      const members = await membersFor(token);
      if (!members.some(member => member.id === id)) throw Object.assign(new Error('不在家庭成员名单中'), { status: 403 });
      const rows = [];
      let chunk;
      do {
        chunk = await request('/rest/v1/family_ledger_entries?select=member_id,entry_id,body,stamp,change_id'
          + `&order=member_id,entry_id&limit=${batchSize}&offset=${rows.length}`, { token });
        rows.push(...chunk);
      } while (chunk.length === batchSize);
      const sent = new Set(outgoing.map(row => row.change_id));
      await serialize('state', () => {
        if (user() !== id) return;
        const latest = state(id);
        write(prefix + id, { members, rows, lastSync: Date.now(),
          pending: latest.pending.filter(row => !sent.has(row.change_id)) });
      });
    }

    async function synchronize() {
      const signedIn = session();
      if (!signedIn) return false;
      const id = signedIn.id;
      const outgoing = state(id).pending;
      try {
        let current = await credentials(signedIn);
        try { await exchange(id, current, outgoing); }
        catch (error) {
          if (error.status !== 401) throw error;
          current = await credentials(current, true);
          await exchange(id, current, outgoing);
        }
        expired = false;
        problem = '';
        return true;
      } catch (error) {
        problem = expired ? '登录已过期，请重新登录。待同步账单保留在本机。'
          : error.status === 403 ? '账号没有同步权限，请检查家庭成员设置。'
            : '暂时连不上同步服务。待同步账单保留在本机。';
        return false;
      }
    }

    function sync() {
      if (running) return running;
      running = serialize('network', synchronize).finally(() => { running = null; notify(); });
      notify();
      return running;
    }

    return {
      user, signIn, signOut, sync, update,
      entries: () => { const id = user(); return visible(state(id), id); },
      members: () => state(user()).members,
      pending: () => state(user()).pending.length,
      status: () => ({ running: Boolean(running), problem, expired, lastSync: state(user()).lastSync }),
      handles: key => key?.startsWith(prefix),
    };
  }

  if (typeof module === 'object' && module.exports) module.exports = { create, forMember, isConfigured };
  else window.LedgerFamily = { create, forMember, isConfigured };
})();
