const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (ts) => ts ? new Date(ts).toLocaleString() : '—';
const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
  : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
let pollTimer = null, openGuestId = null, openRoomUid = null;
let allRooms = [], allBlocks = [], settings = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin', ...opts,
    headers: { 'Content-Type': 'application/json', 'x-soulmate-admin': '1', ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/admin/login') { showLogin(); }
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

function showLogin(msg) {
  clearInterval(pollTimer);
  $('dashView').classList.add('hidden');
  $('logoutBtn').classList.add('hidden');
  $('whoami').textContent = '';
  $('loginView').classList.remove('hidden');
  if (msg) { $('loginError').textContent = msg; $('loginError').classList.remove('hidden'); }
}
function showDash(username) {
  $('loginView').classList.add('hidden');
  $('dashView').classList.remove('hidden');
  $('logoutBtn').classList.remove('hidden');
  $('whoami').textContent = username ? 'Signed in as ' + username : '';
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').classList.add('hidden');
  $('loginBtn').disabled = true;
  try {
    const res = await post('/api/admin/login', {
      username: $('loginUser').value.trim(), password: $('loginPass').value,
    });
    $('loginPass').value = '';
    showDash(res.username);
    await loadAll();
    startPolling();
  } catch (err) {
    $('loginError').textContent = err.message;
    $('loginError').classList.remove('hidden');
    $('loginUser').setAttribute('aria-invalid', 'true');
    $('loginPass').setAttribute('aria-invalid', 'true');
  } finally { $('loginBtn').disabled = false; }
});
$('logoutBtn').addEventListener('click', async () => {
  try { await post('/api/admin/logout'); } catch { /* still show login */ }
  showLogin();
});

/* tabs */
$('tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tab]');
  if (!btn) return;
  document.querySelectorAll('#tabs .tab').forEach((t) => {
    t.classList.toggle('active', t === btn);
    t.setAttribute('aria-selected', String(t === btn));
  });
  const crumb = $('adminBreadcrumbCurrent');
  if (crumb) crumb.textContent = btn.textContent.replace(/\d+$/, '').trim();
  document.querySelectorAll('[data-panel]').forEach((p) =>
    p.classList.toggle('hidden', p.dataset.panel !== btn.dataset.tab));
  if (btn.dataset.tab === 'log') loadLog().catch(() => {});
  if (btn.dataset.tab === 'breaking') loadBreaking().catch(() => {});
  if (btn.dataset.tab === 'users') loadUsers().catch(() => {});
});

function setBadge(id, n) {
  const el = $(id);
  el.textContent = n || '';
  el.classList.toggle('hidden', !n);
}

/* overview + controls + announcement state */
function renderOverview(stats) {
  $('ovOnline').textContent = stats.online;
  $('ovLiveChats').textContent = stats.liveChats;
  $('ovRooms').textContent = stats.rooms;
  $('ovMembers').textContent = stats.members;
  $('ovDevices').textContent = stats.devices;
  $('ovMessages').textContent = stats.messages;
  $('ovToday').textContent = stats.messagesToday;
  $('ovReports').textContent = stats.pendingReports;
  $('ovAppeals').textContent = stats.pendingAppeals;
  $('ovRestricted').textContent = stats.restricted;
  $('ovBlocks').textContent = stats.blocks;
  $('ovWaiting').textContent = stats.waiting;
  $('ovViewOnce').textContent =
    (stats.viewOnceSent || 0) + ' / ' + (stats.viewOnceOpened || 0);
  $('ovDisappearing').textContent =
    (stats.disappearingActive || 0) + ' / ' + (stats.disappearingExpired || 0);
  setBadge('badgeReports', stats.pendingReports);
  setBadge('badgeAppeals', stats.pendingAppeals);
  settings = stats.settings;
  const s = settings;
  $('ovSiteState').innerHTML =
    '<b>Site state:</b> ' +
    (s.maintenance ? '<span class="badge">Maintenance — site off</span>' : '<span class="badge ok">Site on</span>') + ' ' +
    (s.liveChatEnabled ? '<span class="badge ok">Live chat on</span>' : '<span class="badge warn">Live chat off</span>') + ' ' +
    (s.uidEnabled ? '<span class="badge ok">UID groups on</span>' : '<span class="badge warn">UID groups off</span>') + ' ' +
    ' <span class="badge info">Group limit ' + esc(s.groupLimit) + '</span>' +
    Object.entries(s.features || {}).filter(([, on]) => !on)
      .map(([k]) => ' <span class="badge warn">' +
        esc(k.replace(/Enabled$/, '')) + ' off</span>').join('') +
    (s.announcementEnabled && s.announcementText
      ? '<div class="excerpt">📣 ' + esc(s.announcementText) + '</div>' : '');
  // Controls (only overwrite when not being edited)
  if (document.activeElement !== $('ctlLimit')) $('ctlLimit').value = s.groupLimit;
  $('ctlSiteOn').checked = !s.maintenance;
  $('ctlLive').checked = s.liveChatEnabled;
  $('ctlUid').checked = s.uidEnabled;
  if (document.activeElement !== $('announceText')) $('announceText').value = s.announcementText || '';
  $('announceOn').checked = s.announcementEnabled;
  // v25 feature toggles + content inputs (don't fight the editor).
  document.querySelectorAll('[data-feature]').forEach((el) => {
    el.checked = !s.features || s.features[el.dataset.feature] !== false;
  });
  document.querySelectorAll('[data-content]').forEach((el) => {
    if (document.activeElement !== el) {
      el.value = (s.content && s.content[el.dataset.content]) || '';
    }
  });
}

/* rooms */
function renderRooms() {
  const q = $('roomSearch').value.trim().toLowerCase();
  const rooms = allRooms.filter((r) => !q ||
    r.uid.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q));
  $('rooms').innerHTML = rooms.map((r) => `
    <div class="card">
      <div class="row">
        <b>${esc(r.name || r.uid)}</b>
        ${r.name ? '<span class="mono muted">' + esc(r.uid) + '</span>' : ''}
        <span class="badge ${r.memberCount >= r.maxMembers ? 'warn' : 'ok'}">${r.memberCount} / ${r.maxMembers} people</span>
        <span class="muted small">${r.messageCount} message(s)</span>
        <span class="spacer"></span>
        <span class="muted small">last activity ${when(r.lastTs)}</span>
      </div>
      <div class="muted small">${(r.members || []).map((m) => esc(m.nickname)).join(' · ') || 'No members yet'}</div>
      <p class="row">
        <button class="small" data-open-room="${esc(r.uid)}">Open chat</button>
        <button class="plain small" data-rename-room="${esc(r.uid)}">Rename</button>
        <button class="plain small" data-reset-room="${esc(r.uid)}">Reset members</button>
        <button class="plain small" data-clear-room="${esc(r.uid)}">Clear history</button>
        <button class="danger small" data-delete-room="${esc(r.uid)}">Delete room</button>
      </p>
    </div>`).join('') || '<p class="empty-state">No UID rooms match. Try another search.</p>';
  bindRoomButtons($('rooms'));
}
function bindRoomButtons(root) {
  root.querySelectorAll('[data-open-room]').forEach((b) =>
    b.addEventListener('click', () => openRoom(b.dataset.openRoom)));
  root.querySelectorAll('[data-rename-room]').forEach((b) =>
    b.addEventListener('click', async () => {
      const name = prompt('New chat name for ' + b.dataset.renameRoom + ' (empty clears it):');
      if (name === null) return;
      await post('/api/admin/rooms/rename', { uid: b.dataset.renameRoom, name });
      await loadAll();
      if (openRoomUid === b.dataset.renameRoom) openRoom(openRoomUid);
    }));
  root.querySelectorAll('[data-reset-room]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Reset members of "' + b.dataset.resetRoom + '"? Current devices lose their places; history is kept.')) return;
      await post('/api/admin/rooms/reset-members', { uid: b.dataset.resetRoom });
      await loadAll();
    }));
  root.querySelectorAll('[data-clear-room]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Delete ALL messages in "' + b.dataset.clearRoom + '"? The room and members stay. This cannot be undone.')) return;
      await post('/api/admin/rooms/clear-history', { uid: b.dataset.clearRoom });
      await loadAll();
      if (openRoomUid === b.dataset.clearRoom) openRoom(openRoomUid);
    }));
  root.querySelectorAll('[data-delete-room]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Delete room "' + b.dataset.deleteRoom + '" completely, including all messages? This cannot be undone.')) return;
      await post('/api/admin/rooms/delete', { uid: b.dataset.deleteRoom });
      if (openRoomUid === b.dataset.deleteRoom) { openRoomUid = null; $('roomDetail').innerHTML = ''; }
      await loadAll();
    }));
}
async function openRoom(uid) {
  openRoomUid = uid;
  const data = await api('/api/admin/rooms/' + encodeURIComponent(uid) + '/messages');
  const r = data.room;
  const senderSides = new Map();
  let prevSender = null;
  const historyHtml = data.messages.map((m) => {
    const senderKey = m.fromDevice || m.fromNickname;
    if (!senderSides.has(senderKey)) senderSides.set(senderKey, senderSides.size % 2);
    const alt = senderSides.get(senderKey) === 1;
    const showMeta = senderKey !== prevSender;
    prevSender = senderKey;
    const meta = esc(m.fromNickname) + ' \u00b7 ' + when(m.ts) +
      (m.kind && m.kind !== 'text' ? ' \u00b7 ' + esc(m.kind) : '') +
      (m.disappearing ? ' \u00b7 \u23F3 disappearing' : '') +
      (m.deleted ? ' \u00b7 Deleted' : '');
    return '<div class="history-row' + (alt ? ' alt' : '') + '">' +
      '<div class="history-msg">' +
      (showMeta ? '<div class="history-meta">' + meta + '</div>' : '') +
      (m.deleted ? '<span class="history-note">[deleted message]</span>'
        : m.viewOnce ? '<div class="history-text">👁 View once ' +
          (m.kind === 'video' ? 'video' : 'photo') +
          (m.viewOnceOpened ? ' · Opened' : ' · Not opened') + '</div>'
        : m.text ? '<div class="history-text">' + esc(m.text) + '</div>' : '') +
      (m.caption ? '<div class="history-note">Caption: ' + esc(m.caption) + '</div>' : '') +
      (m.mediaSize ? '<div class="history-note">' + esc(m.mime || m.kind) + ' \u00b7 ' + fmtSize(m.mediaSize) +
        (m.duration ? ' \u00b7 ' + m.duration + 's' : '') + '</div>' : '') +
      (m.data ? '<img alt="Chat image" src="' + m.data + '" />' : '') +
      '</div>' +
      (m.deleted ? '' : '<button class="danger history-del" data-del-msg="' + esc(m.id) +
        '" type="button" title="Delete message" aria-label="Delete message">\u00d7</button>') +
      '</div>';
  }).join('');
  $('roomDetail').innerHTML = `
    <div class="card" style="border-color:var(--line-strong)">
      <div class="row">
        <b>${esc(r.name || r.uid)}</b>
        <span class="mono muted">${esc(r.uid)}</span>
        <span class="badge ok">${r.memberCount} / ${r.maxMembers} people</span>
        <span class="muted small">${r.messageCount} message(s) · created ${when(r.createdAt)}</span>
        ${r.viewOnceCount ? '<span class="badge info">👁 view once ' + r.viewOnceOpenedCount + '/' + r.viewOnceCount + ' opened</span>' : ''}
        ${(r.disappearingActiveCount || r.disappearingExpiredCount) ? '<span class="badge info">⏳ disappearing ' + r.disappearingActiveCount + ' active · ' + r.disappearingExpiredCount + ' expired</span>' : ''}
        <span class="spacer"></span>
        <button class="plain small" id="closeRoomBtn" type="button">Close</button>
      </div>
      <h3 style="margin:18px 0 6px;font-size:1rem">Members</h3>
      ${data.members.map((m) => `
        <div class="row" style="padding:6px 0;border-bottom:1px solid var(--line)">
          <b>${esc(m.nickname)}</b>
          ${m.online ? '<span class="badge ok">Online</span>' : '<span class="badge info">Offline</span>'}
          ${m.restricted ? '<span class="badge">Restricted</span>' : ''}
          ${m.strikeCount ? '<span class="badge warn">' + m.strikeCount + ' strike(s)</span>' : ''}
          <span class="muted small">joined ${when(m.joinedAt)}</span>
          <span class="spacer"></span>
          <button class="danger small" data-kick="${esc(m.deviceHash)}">Remove from group</button>
        </div>`).join('') || '<p class="muted">No members.</p>'}
      <h3 style="margin:14px 0 2px;font-size:.95rem">Message history</h3>
      <div class="history-thread">
      ${historyHtml || '<p class="empty-state">No messages yet.</p>'}
      </div>
    </div>`;
  $('closeRoomBtn').addEventListener('click', () => {
    openRoomUid = null; $('roomDetail').innerHTML = '';
  });
  $('roomDetail').querySelectorAll('[data-kick]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Remove this member from the group? They can rejoin with the UID unless the group is full.')) return;
      await post('/api/admin/rooms/kick', { uid, deviceHash: b.dataset.kick });
      await loadAll(); openRoom(uid);
    }));
  $('roomDetail').querySelectorAll('[data-del-msg]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Delete this message for everyone?')) return;
      await post('/api/admin/rooms/delete-message', { uid, messageId: b.dataset.delMsg });
      openRoom(uid);
    }));
  $('roomDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('roomSearch').addEventListener('input', renderRooms);

/* users */
async function loadUsers() {
  const q = $('userSearch').value.trim();
  const { users } = await api('/api/admin/users?q=' + encodeURIComponent(q));
  $('users').innerHTML = users.map((u) => `
    <div class="card">
      <div class="row">
        <b>${esc(u.nickname)}</b>
        ${u.online ? '<span class="badge ok">Online</span>' : '<span class="badge info">Offline</span>'}
        ${u.restricted ? '<span class="badge">Restricted</span>' : ''}
        ${u.strikeCount ? '<span class="badge warn">' + u.strikeCount + ' strike(s)</span>' : ''}
        <span class="spacer"></span>
        <span class="muted small">joined ${when(u.createdAt)}</span>
      </div>
      <div class="mono muted small">${esc(u.id)}</div>
      <div class="muted small">Groups: ${u.rooms.length ? u.rooms.map(esc).join(' · ') : 'none'}
        · Blocks involved: ${u.blockCount}${u.banReason ? ' · Restriction: ' + esc(u.banReason) : ''}</div>
      <div class="muted small">Privacy: read receipts ${u.privacy && u.privacy.readReceipts === false ? 'off' : 'on'}
        · last seen ${u.lastSeenAt ? when(u.lastSeenAt) : '—'}</div>
      <p class="row">
        ${u.restricted
          ? '<button class="small" data-unban="' + esc(u.id) + '">Unban</button>'
          : '<button class="danger small" data-ban="' + esc(u.id) + '">Restrict (ban)</button>'}
        ${allBlocks.filter((b) => b.blockerId === u.id || b.blockedId === u.id)
          .map((b) => '<button class="plain small" data-unblock="' + esc(b.id) + '">Remove block with ' +
            esc(b.blockerId === u.id ? b.blockedNickname : b.blockerNickname) + '</button>').join('')}
      </p>
    </div>`).join('') || '<p class="empty-state">No users match. Try another search.</p>';
  bindModeration($('users'));
}
let userTimer = null;
$('userSearch').addEventListener('input', () => {
  clearTimeout(userTimer);
  userTimer = setTimeout(() => loadUsers().catch(() => {}), 300);
});

/* reports / appeals / blocks / restricted */
function renderReports(reports) {
  $('reports').innerHTML = reports.map((r) => `
    <div class="card">
      <div class="row">
        <span class="tag">${esc(r.reason)}</span>
        ${r.auto ? '<span class="tag">Auto-report</span>' : ''}
        ${r.resolved ? '<span class="badge ok">Resolved</span>' : '<span class="badge warn">Pending</span>'}
        <span class="spacer"></span><span class="muted small">${when(r.ts)}</span>
      </div>
      <div class="muted">Reported: <b>${esc(r.reportedNickname)}</b>
        · by ${esc(r.reporterNickname)}${r.uid ? ' · group <span class="mono">' + esc(r.uid) + '</span>' : ''}</div>
      ${r.note ? '<div>Note: ' + esc(r.note) + '</div>' : ''}
      <div class="excerpt">${(r.excerpt || []).map((m) =>
        '<div><b>' + esc(m.nickname) + ':</b> ' + esc(m.text) + '</div>').join('')
        || '<div class="muted">No messages captured.</div>'}</div>
      <p class="row">
        ${r.resolved ? '' : '<button class="small" data-resolve="' + esc(r.id) + '">Mark resolved</button>'}
        <button class="plain small" data-dismiss="' + esc(r.id) + '">Dismiss</button>
        <button class="danger small" data-ban="${esc(r.reportedId || r.reportedGuestId)}">Restrict reported user</button>
      </p>
    </div>`).join('') || '<p class="empty-state">No reports yet. All clear.</p>';
  $('reports').querySelectorAll('[data-resolve]').forEach((b) =>
    b.addEventListener('click', async () => {
      await post('/api/admin/reports/resolve', { id: b.dataset.resolve });
      await loadAll();
    }));
  $('reports').querySelectorAll('[data-dismiss]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Dismiss and delete this report?')) return;
      await post('/api/admin/reports/dismiss', { id: b.dataset.dismiss });
      await loadAll();
    }));
  bindModeration($('reports'));
}
function renderAppeals(appeals) {
  $('appeals').innerHTML = appeals.map((a) => `
    <div class="card">
      <div class="row">
        <b>${esc(a.nickname)}</b>
        ${a.banned ? '<span class="badge">Restricted</span>' : '<span class="badge ok">Can chat</span>'}
        ${a.unread ? '<span class="badge info">' + a.unread + ' new</span>' : ''}
        <span class="spacer"></span><span class="muted small">${when(a.updatedAt)}</span>
      </div>
      ${a.lastMessage ? '<div class="excerpt"><b>' +
        (a.lastMessage.from === 'admin' ? 'You' : esc(a.nickname)) + ':</b> ' +
        esc(a.lastMessage.text) + '</div>' : ''}
      <p class="row">
        <button class="plain small" data-open="${esc(a.guestId)}">Open thread</button>
        ${a.banned ? '<button class="small" data-unban="' + esc(a.guestId) + '">Unban</button>' : ''}
      </p>
    </div>`).join('') || '<p class="empty-state">No Help Center appeals yet.</p>';
  $('appeals').querySelectorAll('[data-open]').forEach((b) =>
    b.addEventListener('click', () => openThread(b.dataset.open)));
  bindModeration($('appeals'));
}
async function openThread(guestId) {
  openGuestId = guestId;
  const { appeal } = await api('/api/admin/appeals/' + encodeURIComponent(guestId));
  $('appealThread').innerHTML = `
    <div class="card">
      <div class="row"><b>Help Center — ${esc(appeal.nickname)}</b>
        ${appeal.banned ? '<span class="badge">Restricted</span>' : '<span class="badge ok">Can chat</span>'}
        <span class="spacer"></span>
        ${appeal.banned ? '<button class="small" data-unban="' + esc(appeal.guestId) + '">Unban</button>' : ''}
      </div>
      <div class="thread" id="threadMessages">
        ${(appeal.messages || []).map((m) => `
          <div class="msg ${m.from}">${esc(m.text)}
            <span class="when">${m.from === 'admin' ? 'You' : esc(appeal.nickname)} · ${when(m.ts)}</span>
          </div>`).join('') || '<p class="empty-state">No messages yet.</p>'}
      </div>
      <form class="row" id="replyForm">
        <input id="replyText" type="text" maxlength="1000" placeholder="Reply as the Help Center…"
          autocomplete="off" style="flex:1;min-width:0" />
        <button type="submit">Send reply</button>
      </form>
    </div>`;
  const box = $('threadMessages');
  box.scrollTop = box.scrollHeight;
  bindModeration($('appealThread'));
  $('replyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('replyText').value.trim();
    if (!text) return;
    $('replyText').value = '';
    await post('/api/admin/appeals/reply', { userId: guestId, text });
    await openThread(guestId);
    await loadAll();
  });
}
function renderBlocks(blocks) {
  allBlocks = blocks;
  $('blocks').innerHTML = blocks.map((b) => `
    <div class="card">
      <div class="row">
        <span><b>${esc(b.blockerNickname)}</b> blocked <b>${esc(b.blockedNickname)}</b></span>
        <span class="badge info">${esc(b.source)}</span>
        <span class="spacer"></span><span class="muted small">${when(b.ts)}</span>
      </div>
      <p><button class="plain small" data-unblock="${esc(b.id)}">Remove block</button></p>
    </div>`).join('') || '<p class="empty-state">No blocks.</p>';
  bindModeration($('blocks'));
}
function renderBanned(banned) {
  $('banned').innerHTML = banned.map((b) => `
    <div class="card">
      <div class="row"><b>${esc(b.nickname || b.userId)}</b>
        <span class="badge">Restricted</span>
        <span class="spacer"></span><span class="muted small">since ${when(b.ts)}</span></div>
      <div class="muted small">${b.reason ? 'Reason: ' + esc(b.reason) : ''}</div>
      <p class="row">
        <button class="plain small" data-open="${esc(b.userId || b.guestId)}">Open Help Center thread</button>
        <button class="small" data-unban="${esc(b.userId || b.guestId)}">Unban</button>
      </p>
    </div>`).join('') || '<p class="muted">Nobody is restricted right now.</p>';
  $('banned').querySelectorAll('[data-open]').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelector('[data-tab="appeals"]').click();
      openThread(b.dataset.open);
    }));
  bindModeration($('banned'));
}
function bindModeration(root) {
  root.querySelectorAll('[data-ban]').forEach((b) => {
    if (b.dataset.bound) return; b.dataset.bound = '1';
    b.addEventListener('click', async () => {
      if (!confirm('Restrict this user? They can enter the site but cannot chat until unbanned.')) return;
      await post('/api/admin/ban', { userId: b.dataset.ban });
      await loadAll();
    });
  });
  root.querySelectorAll('[data-unban]').forEach((b) => {
    if (b.dataset.bound) return; b.dataset.bound = '1';
    b.addEventListener('click', async () => {
      if (!confirm('Unban this user? They can chat again right away.')) return;
      await post('/api/admin/unban', { userId: b.dataset.unban });
      await loadAll();
      if (openGuestId) openThread(openGuestId).catch(() => {});
    });
  });
  root.querySelectorAll('[data-unblock]').forEach((b) => {
    if (b.dataset.bound) return; b.dataset.bound = '1';
    b.addEventListener('click', async () => {
      if (!confirm('Remove this block? They can message each other again.')) return;
      await post('/api/admin/blocks/remove', { id: b.dataset.unblock });
      await loadAll();
    });
  });
}


/* v50 breaking captions: all captions (admin + pinned + albd),
   each edit / on-off / delete; add new caption. No links. */
let breakingItems = [];
const captionKind = (it) => it.kind === 'pinned' ? 'Pinned post'
  : it.kind === 'albd' ? 'সর্বশেষ সংবাদ' : 'আপনার যোগ করা';
function renderBreaking() {
  $('breakingList').innerHTML = breakingItems.map((it) => `
    <div class="card" style="margin-bottom:10px">
      <div style="font-weight:700" lang="bn">${esc(it.title)}</div>
      <div class="muted small">${captionKind(it)} · ${it.enabled ? 'Showing on homepage' : 'Hidden (off)'}${it.createdAt ? ' · ' + when(it.createdAt) : ''}</div>
      <p class="row" style="margin-top:8px">
        <button class="plain" type="button" data-breaking-toggle="${esc(it.id)}">${it.enabled ? 'Turn off' : 'Turn on'}</button>
        <button class="plain" type="button" data-breaking-edit="${esc(it.id)}">Edit</button>
        <button class="plain" type="button" data-breaking-delete="${esc(it.id)}">Delete</button>
      </p>
    </div>`).join('') ||
    '<p class="empty-state">No caption yet. Add one above — it will show on the homepage automatically.</p>';
}
async function loadBreaking() {
  const d = await api('/api/admin/breaking-news');
  breakingItems = d.items || [];
  renderBreaking();
}
$('breakingAdd').addEventListener('click', async () => {
  const title = $('breakingTitle').value.trim();
  if (!title) { $('breakingStatus').textContent = 'Write the caption first.'; return; }
  try {
    const d = await post('/api/admin/breaking-news', { title });
    breakingItems = d.items || [];
    $('breakingTitle').value = '';
    $('breakingStatus').textContent = 'Added — now showing on the homepage.';
    renderBreaking();
  } catch (e) { $('breakingStatus').textContent = 'Error: ' + e.message; }
});
$('breakingList').addEventListener('click', async (e) => {
  const toggle = e.target.closest('[data-breaking-toggle]');
  const edit = e.target.closest('[data-breaking-edit]');
  const del = e.target.closest('[data-breaking-delete]');
  try {
    if (toggle) {
      const it = breakingItems.find((x) => x.id === toggle.dataset.breakingToggle);
      const d = await post('/api/admin/breaking-news/update',
        { id: it.id, enabled: !it.enabled });
      breakingItems = d.items || []; renderBreaking();
    } else if (edit) {
      const it = breakingItems.find((x) => x.id === edit.dataset.breakingEdit);
      const title = prompt('Caption:', it.title);
      if (title === null || !title.trim()) return;
      const d = await post('/api/admin/breaking-news/update',
        { id: it.id, title: title.trim() });
      breakingItems = d.items || []; renderBreaking();
      $('breakingStatus').textContent = 'Saved — homepage updated.';
    } else if (del) {
      if (!confirm('Delete this caption? It will not come back.')) return;
      const d = await post('/api/admin/breaking-news/delete',
        { id: del.dataset.breakingDelete });
      breakingItems = d.items || []; renderBreaking();
      $('breakingStatus').textContent = 'Deleted.';
    }
  } catch (err) { $('breakingStatus').textContent = 'Error: ' + err.message; }
});

/* announcement + controls */
async function saveAnnouncement(broadcast) {
  const text = $('announceText').value.trim();
  const enabled = $('announceOn').checked;
  if (broadcast && !text) { $('announceStatus').textContent = 'Write the announcement first.'; return; }
  if (broadcast && !confirm('Send this announcement as a message into ALL UID groups?')) return;
  const res = await post('/api/admin/announcement', { text, enabled, broadcast });
  $('announceStatus').textContent = 'Saved.' +
    (res.broadcastRooms ? ' Sent into ' + res.broadcastRooms + ' group(s).' : '');
  await loadAll();
}
$('announceSave').addEventListener('click', () => saveAnnouncement(false).catch((e) => {
  $('announceStatus').textContent = 'Error: ' + e.message;
}));
$('announceBroadcast').addEventListener('click', () => saveAnnouncement(true).catch((e) => {
  $('announceStatus').textContent = 'Error: ' + e.message;
}));
$('controlsSave').addEventListener('click', async () => {
  const maintenance = !$('ctlSiteOn').checked;
  if (maintenance && !confirm('Turn the site OFF for visitors? They will see a maintenance page. You can turn it back on here anytime.')) return;
  try {
    const features = {};
    document.querySelectorAll('[data-feature]').forEach((el) => {
      features[el.dataset.feature] = el.checked;
    });
    const content = {};
    document.querySelectorAll('[data-content]').forEach((el) => {
      content[el.dataset.content] = el.value.trim();
    });
    await post('/api/admin/settings', {
      maintenance,
      liveChatEnabled: $('ctlLive').checked,
      uidEnabled: $('ctlUid').checked,
      groupLimit: Number($('ctlLimit').value) || 20,
      features, content,
    });
    $('controlsStatus').textContent = 'Saved — live for all visitors now.';
    await loadAll();
  } catch (e) { $('controlsStatus').textContent = 'Error: ' + e.message; }
});

/* log + account */
async function loadLog() {
  const { log } = await api('/api/admin/log');
  $('adminLog').innerHTML = log.map((l) => `
    <div class="log-row">
      <span class="tag">${esc(l.action)}</span>
      <span style="flex:1;min-width:0" class="mono">${esc(l.detail || '')}</span>
      <span class="muted small">${when(l.ts)}</span>
    </div>`).join('') || '<p class="empty-state">No admin actions yet.</p>';
}
$('changePwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await post('/api/admin/change-password', {
      currentPassword: $('pwCurrent').value, newPassword: $('pwNew').value,
    });
    $('pwCurrent').value = ''; $('pwNew').value = '';
    $('pwStatus').textContent = 'Password changed. Other admin sessions are logged out.';
  } catch (err) { $('pwStatus').textContent = 'Error: ' + err.message; }
});

async function loadAll() {
  const [stats, rooms, appeals, reports, blocks, banned] = await Promise.all([
    api('/api/admin/stats'), api('/api/admin/rooms'), api('/api/admin/appeals'),
    api('/api/admin/reports'), api('/api/admin/blocks'), api('/api/admin/banned'),
  ]);
  renderOverview(stats);
  allRooms = rooms.rooms;
  renderRooms();
  renderAppeals(appeals.appeals);
  renderReports(reports.reports);
  renderBlocks(blocks.blocks);
  renderBanned(banned.banned);
  $('status').textContent = 'Updated ' + new Date().toLocaleTimeString() +
    ' · ' + stats.pendingReports + ' report(s) pending · ' +
    stats.pendingAppeals + ' unread appeal message(s)';
}
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (!document.hidden && !$('dashView').classList.contains('hidden')) {
      loadAll().catch(() => {});
    }
  }, 20000);
}
$('refreshBtn').addEventListener('click', () => loadAll().catch((e) => {
  $('status').textContent = 'Error: ' + e.message;
}));

(async () => {
  try {
    const s = await api('/api/admin/session');
    if (!s.configured) {
      showLogin('Admin login is not set up yet. Set ADMIN_USERNAME and ADMIN_PASSWORD on the server (Render → Environment), then reload.');
      return;
    }
    if (s.authenticated) {
      showDash(s.username);
      await loadAll();
      startPolling();
    } else showLogin();
  } catch { showLogin(); }
})();

/* v49: mobile admin app (PWA) install + service worker.
   API calls always go to network (SW bypasses /api), so mobile
   updates reach the site live; login session cookie persists. */
let deferredInstall = null;
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
function refreshInstallBanner() {
  const b = $('installBanner');
  if (b) b.classList.toggle('hidden', isStandalone());
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); deferredInstall = e; refreshInstallBanner();
});
window.addEventListener('appinstalled', () => { deferredInstall = null; refreshInstallBanner(); });
$('installBtn').addEventListener('click', async () => {
  if (deferredInstall) {
    deferredInstall.prompt();
    try { await deferredInstall.userChoice; } catch {}
    deferredInstall = null; refreshInstallBanner();
  } else {
    $('installHint').textContent = 'Chrome মেনু (⋮) চাপুন, তারপর Add to Home screen / Install app চাপুন — হোম স্ক্রিনে অ্যাডমিন অ্যাপের আইকন আসবে। iPhone হলে Share > Add to Home Screen।';
  }
});
refreshInstallBanner();
$('quickBreakingBtn').addEventListener('click', () => {
  document.querySelector('[data-tab="breaking"]').click();
  setTimeout(() => { $('breakingTitle').focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); }, 60);
});
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
