// The publishable key is intended for browser use. Never put a service-role key here.
const PROJECT_URL = 'https://pjjbarlccyijwadrizow.supabase.co';
const KEY = 'sb_publishable_f5FL28KU3DsN6IavnfEmwg_upmZgo9j';
const SESSION_KEY = 'booking-v8-session';
const CHOICE_KEY = 'booking-v9-choice';
const $ = id => document.getElementById(id);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUUID = value => typeof value === 'string' && uuidPattern.test(value);
let share = new URL(location.href).searchParams.get('host');
const halfHours = Array.from({ length: 48 }, (_, i) => i * 30);
const dayMs = 86400000;
const zone = 'Asia/Shanghai';
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * dayMs).toISOString().slice(0, 10);
const minuteAt = (day, minute) => Date.parse(day + 'T00:00:00+08:00') + minute * 60000;
const fmt = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
const range = (day, start, end) => {
  const endDay = addDays(day, Math.floor(end / 1440));
  return day + ' ' + fmt(start) + ' – ' + (day === endDay ? '' : endDay + ' ') + fmt(end % 1440);
};
const dayLabel = day => Number(day.slice(5, 7)) + '月' + Number(day.slice(8)) + '日';
const firstDayOfMonth = day => day.slice(0, 7) + '-01';
function nextMonthStart(day) {
  const date = new Date(firstDayOfMonth(day) + 'T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
}
const previousMonthStart = day => firstDayOfMonth(addDays(firstDayOfMonth(day), -1));
const state = { session: null, calendar: null, center: null, selected: null, booking: null, receipt: null };
let authBusy = false;
let writing = false;
let calendarVersion = 0;
let calendarLoading = true;
let centerVersion = 0;
let receiptVersion = 0;
let refreshing;
let sessionVersion = 0;

function status(id, value, error = false) {
  $(id).textContent = value;
  $(id).classList.toggle('error', error);
}
function friendly(error) {
  const message = error?.message || '';
  if (/[\u3400-\u9fff]/.test(message)) return message;
  if (error?.code === 'PGRST202' || /schema cache|function .* does not exist/i.test(message)) {
    return '数据库尚未升级，请在 Supabase 执行 upgrade-v9.sql 后刷新。';
  }
  if (/email not confirmed/i.test(message)) return '请先打开确认邮件验证邮箱，再登录。';
  if (/email address not authorized/i.test(message)) return '网站暂时无法向此邮箱发送验证邮件，请联系站点管理者检查邮件配置。';
  if (/invalid login/i.test(message)) return '邮箱或密码不正确。';
  if (/signup.*disabled/i.test(message)) return '此站尚未开放注册，请联系站点管理者开启邮箱注册。';
  if (/weak password|password should/i.test(message)) return '密码不符合要求，请换一个更长、更复杂的密码。';
  if (error?.status === 429) return '操作过于频繁，请稍后重试。';
  if ([401, 403].includes(error?.status)) return '登录状态已失效或权限不足，请重新登录。';
  return '操作失败，请稍后重试。';
}
async function request(path, body, token) {
  const headers = { apikey: KEY };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    let response;
    try {
      response = await fetch(PROJECT_URL + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal, cache: 'no-store'
      });
    } catch {
      throw Error('无法连接 Supabase，请检查网络后重试。');
    }
    let raw;
    try { raw = await response.text(); } catch { throw Error('网络连接中断，请重试。'); }
    let data;
    try { data = raw ? JSON.parse(raw) : null; } catch { throw Error('服务器返回异常，请稍后重试。'); }
    if (response.ok) return data;
    throw Object.assign(new Error(data?.message || data?.msg || data?.error_description || data?.error), {
      code: data?.code ?? data?.error_code, status: response.status
    });
  } finally {
    clearTimeout(timer);
  }
}
function setSession(session) {
  state.session = session;
  sessionVersion++;
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}
function normalize(session) {
  return { ...session, expires_at: Number(session.expires_at) || Math.floor(Date.now() / 1000) + Number(session.expires_in || 3600) };
}
async function getToken() {
  const session = state.session;
  if (!session || session.expires_at > Date.now() / 1000 + 45) return session?.access_token;
  if (!refreshing) {
    const version = sessionVersion;
    refreshing = request('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refresh_token })
      .then(result => { if (version === sessionVersion) setSession(normalize(result)); })
      .catch(error => {
        if (version !== sessionVersion) return;
        if ([400, 401, 403].includes(error.status)) {
          setSession(null);
          state.selected = null;
          state.booking = null;
          state.center = null;
          renderAuth();
          status('accountStatus', '登录已过期，请重新登录。', true);
          return;
        }
        throw error;
      }).finally(() => { refreshing = null; });
  }
  await refreshing;
  return state.session?.access_token;
}
async function rpc(name, args = {}, needsAccount = true) {
  const token = await getToken();
  if (needsAccount && !token) throw Error('请先登录。');
  return request('/rest/v1/rpc/' + name, args, token);
}
function button(label, action) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', action);
  return b;
}
function card(root, text, actions = []) {
  const element = document.createElement('div');
  element.className = 'card';
  element.textContent = text;
  for (const [label, action] of actions) element.append(button(label, action));
  root.append(element);
}
function addOptions(id, values, label, initial) {
  $(id).replaceChildren(...values.map(value => new Option(label(value), value)));
  $(id).value = initial;
}
const durationLabel = n => n < 60 ? n + '分钟' : Math.floor(n / 60) + '小时' + (n % 60 ? n % 60 + '分钟' : '');
addOptions('duration', Array.from({length: 144}, (_, i) => (i + 1) * 30), durationLabel, 60);
addOptions('openStart', halfHours, fmt, 540);
addOptions('openEnd', [...halfHours, 1440], fmt, 720);
for (const id of ['day', 'openDay', 'endDay']) {
  $(id).value = $(id).min = today();
  $(id).max = addDays(today(), 365);
}

function prepareCalendar(pages, month) {
  const available = new Set();
  const queue = new Map();
  for (const page of pages) {
    for (const window of page.windows || []) {
      for (let min = window.s; min < window.e; min += 30) available.add(minuteAt(window.day, min));
    }
    for (const item of page.queue || []) queue.set(item.id, item);
  }
  return {state: pages[0].state, month, available, queue: [...queue.values()]};
}
function freeStarts(day, duration) {
  const free = state.calendar?.available;
  if (!free || state.calendar.state !== 'ready') return [];
  const now = Date.now();
  return halfHours.filter(start => {
    const time = minuteAt(day, start);
    if (time <= now) return false;
    for (let minute = 0; minute < duration; minute += 30) {
      if (!free.has(time + minute * 60000)) return false;
    }
    return true;
  });
}
function openDate(day) {
  if (writing || calendarLoading) return;
  $('day').value = day;
  state.selected = null;
  state.booking = null;
  status('bookingStatus', '');
  if (state.calendar?.month === firstDayOfMonth(day)) renderCalendar();
  else loadCalendar();
}

function chooseSlot(slot) {
  if (writing || calendarLoading) return;
  state.selected = slot;
  state.booking = null;
  status('bookingStatus', '');
  renderCalendar();
  if (slot.queue && state.session) $('nick').focus();
}

function renderMonth() {
  const day = $('day').value;
  const month = firstDayOfMonth(day);
  const next = nextMonthStart(day);
  const offset = (new Date(month + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const min = $('day').min, max = $('day').max;
  const duration = Number($('duration').value);
  const root = $('monthDays');
  const focused = root.contains(document.activeElement) ? document.activeElement.dataset.date : null;
  const fragment = document.createDocumentFragment();
  const queueDays = new Set((state.calendar?.queue || []).map(item => item.day));

  $('monthTitle').textContent = Number(month.slice(0, 4)) + '年' + Number(month.slice(5, 7)) + '月';
  $('previousMonth').disabled = writing || calendarLoading || month <= firstDayOfMonth(min);
  $('nextMonth').disabled = writing || calendarLoading || next > max;
  root.setAttribute('aria-busy', String(calendarLoading));

  for (let i = 0; i < offset; i++) {
    const empty = document.createElement('span');
    empty.setAttribute('aria-hidden', 'true');
    fragment.append(empty);
  }
  for (let date = month; date < next; date = addDays(date, 1)) {
    const selectedDate = date;
    const b = button(String(Number(date.slice(8))), () => openDate(selectedDate));
    b.dataset.date = date;
    b.disabled = writing || calendarLoading || state.calendar?.state !== 'ready' || date < min || date > max;
    b.setAttribute('aria-pressed', String(date === day));
    if (date === today()) b.setAttribute('aria-current', 'date');
    const available = !b.disabled && (freeStarts(date, duration).length > 0 || queueDays.has(date));
    b.toggleAttribute('data-available', available);
    b.setAttribute('aria-label', dayLabel(date) + (available ? '，有可约时段或插队名额' : ''));
    fragment.append(b);
  }
  root.replaceChildren(fragment);
  if (focused) root.querySelector('[data-date="' + focused + '"]:not(:disabled)')?.focus({preventScroll:true});
}

function showBookingForm() {
  if (writing) return;
  if (!state.selected) {
    status('bookingStatus', '请先选择一个可约时段。', true);
    $('slots').querySelector('button')?.focus();
    return;
  }
  $('bookingForm').scrollIntoView({block:'nearest'});
  if (state.session) $('nick').focus({preventScroll:true});
  else $('signInToBook').querySelector('a')?.focus({preventScroll:true});
}

function renderCalendar() {
  const calendar = state.calendar;
  const controls = $('calendarControls');
  controls.hidden = calendar?.state !== 'ready';
  if (controls.hidden) {
    renderMonth();
    return;
  }
  const day = $('day').value;
  const duration = Number($('duration').value);
  const starts = freeStarts(day, duration);
  $('slotHeading').textContent = dayLabel(day) + ' · 可约时间';
  $('slots').replaceChildren();
  for (const start of starts) {
    const slot = { day, s: start, e: start + duration };
    const b = button(fmt(start), () => chooseSlot(slot));
    b.setAttribute('aria-pressed', String(state.selected?.day === day && state.selected.s === start && !state.selected.queue));
    $('slots').append(b);
  }
  if (!starts.length) $('slots').textContent = '这一天没有符合所选时长的可预约时段。';

  const queue = state.session ? calendar.queue.filter(item => firstDayOfMonth(item.day) === calendar.month) : [];
  $('queueBox').hidden = false;
  $('queueSignIn').hidden = Boolean(state.session);
  $('queueSlots').replaceChildren();
  if (state.session && !queue.length) $('queueSlots').textContent = '本月暂无可申请插队的时段。';
  for (const item of queue) {
    card($('queueSlots'), range(item.day, item.s, item.e) + ' · ' + item.count + '/3 人申请', [
      ['申请插队', () => chooseSlot({ ...item, queue: true })]
    ]);
  }
  renderBooking();
}
function renderBooking() {
  renderMonth();
  const selection = state.selected;
  $('bookingForm').hidden = !selection;
  $('startBooking').disabled = writing || calendarLoading;
  $('startBooking').hidden = Boolean(selection?.queue);
  $('signInToBook').hidden = Boolean(state.session);
  $('bookingFields').hidden = !state.session;
  $('selectedTime').textContent = selection ? '已选择 ' + range(selection.day, selection.s, selection.e) : '';
  $('bookingLegend').textContent = selection?.queue ? '填写插队申请' : '填写预约信息';
  $('submit').textContent = selection?.queue ? '提交插队申请' : '确认预约';
  $('submit').disabled = writing || !state.session || !selection || state.calendar?.state !== 'ready';
  $('day').disabled = writing;
  $('duration').disabled = writing;
}
async function loadCalendar({preserveBookingStatus = false} = {}) {
  const version = ++calendarVersion;
  calendarLoading = true;
  $('refresh').disabled = true;
  $('calendarControls').hidden = true;
  renderMonth();
  status('calendarStatus', '正在读取开放时间…');
  try {
    if (share !== null && !isUUID(share)) throw Error('预约链接无效，请向对方索取新链接。');
    const day = $('day').value;
    const month = firstDayOfMonth(day);
    const start = month < $('day').min ? $('day').min : month;
    const end = nextMonthStart(day);
    const dates = [start];
    for (let date = addDays(start, 15); date < end && date <= $('day').max; date = addDays(date, 15)) dates.push(date);
    const first = await rpc('booking_v9_calendar', {p_share:share,p_day:start}, false);
    if (version !== calendarVersion) return;
    const remaining = first.state === 'ready'
      ? await Promise.all(dates.slice(1).map(p_day => rpc('booking_v9_calendar',{p_share:share,p_day},false)))
      : [];
    if (version !== calendarVersion) return;
    state.calendar = prepareCalendar([first,...remaining], month);
    const selection = state.selected;
    if (selection && (selection.queue
      ? !state.calendar.queue.some(item => item.id === selection.id)
      : !freeStarts(selection.day, selection.e - selection.s).includes(selection.s))) {
      state.selected = null;
      if (!state.booking && !preserveBookingStatus) status('bookingStatus', '所选时间已不可预约，请重新选择。', true);
    }
    const messages = {
      ready: state.session ? '粉点表示有可约时间或插队名额。' : '粉点表示可约，登录后可提交预约。',
      own: '这是你分享的日历。要预约别人，请打开对方发给你的链接。',
      no_host: '打开对方发给你的链接即可预约，也可以登录后开放自己的时间。'
    };
    status('calendarStatus', messages[first.state] || '暂无开放时间。');
  } catch (error) {
    if (version !== calendarVersion) return;
    state.calendar = null;
    status('calendarStatus', friendly(error), true);
  } finally {
    if (version === calendarVersion) {
      calendarLoading = false;
      $('refresh').disabled = false;
      renderCalendar();
    }
  }
}
$('day').addEventListener('change', () => { if ($('day').checkValidity()) openDate($('day').value); });
$('previousMonth').addEventListener('click', () => {
  const month = previousMonthStart($('day').value);
  openDate(month < $('day').min ? $('day').min : month);
});
$('nextMonth').addEventListener('click', () => openDate(nextMonthStart($('day').value)));
$('startBooking').addEventListener('click', showBookingForm);
$('duration').addEventListener('change', () => {
  state.selected = null;
  state.booking = null;
  status('bookingStatus', '');
  renderCalendar();
});
$('refresh').addEventListener('click', loadCalendar);

const viewHeadings = {visit: 'monthTitle', schedule: 'scheduleTitle', account: 'accountTitle'};
const navLinks = document.querySelectorAll('.bottom-nav a');

function activeView() {
  switch (location.hash) {
    case '#records':
    case '#schedule': return 'schedule';
    case '#availability':
    case '#account': return 'account';
    default: return 'visit';
  }
}
function renderView(move = false) {
  const view = activeView();
  for (const id of Object.keys(viewHeadings)) $(id).hidden = id !== view;
  for (const link of navLinks) {
    if (link.hash === '#' + view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (!move) return;
  if (location.hash === '#availability' && state.session) {
    $('availabilityTitle').focus({preventScroll:true});
    $('availability').scrollIntoView({block:'start'});
  } else {
    $(viewHeadings[view]).focus({preventScroll:true});
    window.scrollTo(0, 0);
  }
}
for (const link of document.querySelectorAll('[data-view-link]')) {
  link.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const navigation = { afterLogin: link.dataset.afterLogin };
    if (location.hash === link.hash) history.replaceState(navigation, '', link.hash);
    else history.pushState(navigation, '', link.hash);
    openView();
  });
}
function openView() {
  renderView(true);
  if (state.session && activeView() === 'account') void loadCenter();
}
window.addEventListener('hashchange', () => {
  openView();
  const token = new URLSearchParams(location.hash.slice(1)).get('booking');
  if (isUUID(token) && token !== state.receipt) void openReceipt(token);
});

function renderAuth() {
  const loggedIn = Boolean(state.session);
  $('authForm').hidden = loggedIn;
  $('scheduleSignIn').hidden = loggedIn;
  for (const id of ['accountEmail','logout','refreshCenter','scheduleContent','scheduleArchive','inboxBox','availability']) {
    $(id).hidden = !loggedIn;
  }
  $('accountEmail').textContent = state.session?.user?.email ?? '';
  if (!loggedIn) {
    centerVersion++;
    for (const id of ['records','history','queueHistory','competitions','inbox','readInbox','windows']) $(id).replaceChildren();
    for (const id of ['navUnread','inboxCount','inboxActions','readInboxBox','competitionsBox','shareBox']) $(id).hidden = true;
    $('inboxBox').open = false;
    $('readInboxBox').open = false;
    $('shareLink').value = '';
    $('share').textContent = '生成预约链接';
    status('scheduleStatus', '');
    status('inboxStatus', '');
  }
  renderCalendar();
}
function finishLogin(returnTo) {
  if (['visit', 'schedule', 'account', 'availability'].includes(returnTo)) {
    const url = new URL(location.href);
    url.hash = returnTo === 'visit' ? '' : returnTo;
    history.replaceState(null, '', url);
    renderView(true);
  } else if (location.hash === '#availability') {
    renderView(true);
  }
  if (activeView() === 'visit' && state.selected) showBookingForm();
}
function pendingSignup() {
  try {
    const saved = JSON.parse(localStorage.getItem(CHOICE_KEY));
    return saved && Date.now() - saved.savedAt <= dayMs ? saved : null;
  } catch {
    return null;
  }
}
function readPendingSelection() {
  try {
    const saved = pendingSignup();
    if (!state.session || !saved || saved.share !== share || saved.email !== state.session.user?.email?.toLowerCase()) return;
    localStorage.removeItem(CHOICE_KEY);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(saved.slot?.day || '')) return;
    if (saved.slot.day < today() || saved.slot.day > $('day').max) return;
    $('day').value = saved.slot.day;
    $('duration').value = saved.slot.e - saved.slot.s;
    state.selected = saved.slot;
  } catch {}
}
function restoreInvite(saved) {
  if (share !== null || !isUUID(saved.share)) return;
  const url = new URL(location.href);
  url.searchParams.set('host',saved.share);
  history.replaceState(null,'',url);
  share = saved.share;
}
async function begin() {
  const hash = new URLSearchParams(location.hash.slice(1));
  let confirmationTarget;
  try {
    try {
      const stored = JSON.parse(localStorage.getItem(SESSION_KEY));
      if (stored?.access_token && stored.refresh_token) state.session = stored;
    } catch {}
    if (hash.has('access_token') || hash.has('error_description')) {
      history.replaceState(null, '', location.pathname + location.search);
      if (hash.has('error_description')) throw Error('邮箱确认链接已过期或无效，请重新注册或登录。');
      const token = hash.get('access_token');
      const refresh = hash.get('refresh_token');
      const signup = pendingSignup();
      if (!token || !refresh || !signup || hash.get('type') !== 'signup') {
        throw Error('请用已验证的邮箱和密码登录后继续。');
      }
      const user = await request('/auth/v1/user', undefined, token);
      if (signup.email !== user.email?.toLowerCase()) throw Error('请用注册时填写的邮箱登录。');
      setSession(normalize({access_token: token, refresh_token: refresh, expires_in: hash.get('expires_in'), user}));
      restoreInvite(signup);
      confirmationTarget = signup.returnTo ?? (signup.slot ? 'visit' : 'account');
      status('accountStatus', '邮箱已确认，登录成功。');
    }
    await getToken();
  } catch (error) {
    status('accountStatus', friendly(error), true);
    if (hash.has('access_token') || hash.has('error_description')) history.replaceState(null, '', '#account');
  }
  readPendingSelection();
  renderAuth();
  renderView();
  await Promise.all([loadCalendar(), loadCenter(), isUUID(hash.get('booking')) ? openReceipt(hash.get('booking')) : null]);
  if (confirmationTarget || location.hash === '#availability') finishLogin(confirmationTarget);
}
async function authenticate(signup) {
  if (authBusy || writing || !$('authForm').reportValidity()) return;
  const email = $('email').value.trim();
  const password = $('password').value;
  if (signup && password.length < 8) {
    status('accountStatus', '注册密码至少需要8位。', true);
    return;
  }
  authBusy = true;
  status('accountStatus', signup ? '正在注册…' : '正在登录…');
  try {
    const current = new URL(location.href);
    current.hash = '';
    const path = signup ? '/auth/v1/signup?redirect_to=' + encodeURIComponent(current.href) : '/auth/v1/token?grant_type=password';
    if (signup) {
      const returnTo = location.hash === '#availability' ? 'availability' : history.state?.afterLogin ?? 'account';
      try { localStorage.setItem(CHOICE_KEY, JSON.stringify({share, slot:state.selected, returnTo, email:email.toLowerCase(), savedAt:Date.now()})); } catch {}
    }
    const response = await request(path, {email, password});
    if (!response?.access_token) {
      status('accountStatus', '请打开邮箱里的确认链接。确认后，回到此预约链接继续。');
      return;
    }
    $('password').value = '';
    setSession(normalize(response));
    readPendingSelection();
    renderAuth();
    status('accountStatus', '登录成功。');
    await Promise.all([loadCalendar(), loadCenter()]);
    if (activeView() === 'account') finishLogin(history.state?.afterLogin);
  } catch (error) {
    status('accountStatus', friendly(error), true);
  } finally {
    authBusy = false;
  }
}
$('authForm').addEventListener('submit', event => { event.preventDefault(); authenticate(false); });
$('signup').addEventListener('click', () => authenticate(true));
$('logout').addEventListener('click', async () => {
  if (authBusy || writing) return;
  authBusy = true;
  try {
    const token = await getToken();
    if (token) await request('/auth/v1/logout?scope=local', {}, token);
  } catch (error) {
    status('accountStatus', friendly(error), true);
    authBusy = false;
    return;
  }
  setSession(null);
  state.center = state.selected = state.booking = state.receipt = null;
  calendarVersion++;
  receiptVersion++;
  $('receipt').hidden = true;
  $('receiptLink').value = '';
  if (location.hash.startsWith('#booking=')) history.replaceState(null,'',location.pathname+location.search);
  for (const id of ['nick','place','reason','password']) $(id).value = '';
  renderAuth();
  status('accountStatus', '已退出登录。');
  status('bookingStatus', '');
  status('availabilityStatus', '');
  authBusy = false;
  await loadCalendar();
});

function secureToken() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const values = crypto.getRandomValues(new Uint8Array(16));
  values[6] = (values[6] & 15) | 64;
  values[8] = (values[8] & 63) | 128;
  const hex = Array.from(values, value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
function receiptFor(token) {
  const link = new URL(location.href);
  link.search = '';
  link.hash = 'booking=' + token;
  return link.href;
}
async function openReceipt(token, reveal = false) {
  const version = ++receiptVersion;
  state.receipt = token;
  $('receipt').hidden = false;
  $('receiptLink').value = receiptFor(token);
  status('receiptStatus', '正在查询…');
  if (reveal) $('receipt').scrollIntoView({behavior:'smooth'});
  try {
    const row = await rpc('lookup_booking', {p_token: token}, false);
    if (version !== receiptVersion) return;
    const outcome = row?.cancel_reason === '被人插队' ? '预约失败回执：被人插队'
      : row?.status === 'cancelled' ? '已取消：' + row.cancel_reason : '预约已确认';
    status('receiptStatus', row ? recordText(row) + '\n' + outcome : '暂未查到预约，可以稍后刷新查询。');
  } catch (error) {
    if (version === receiptVersion) status('receiptStatus', friendly(error), true);
  }
}
async function copy(id, statusId) {
  try {
    await navigator.clipboard.writeText($(id).value);
    status(statusId, '链接已复制。');
  } catch {
    $(id).focus();
    $(id).select();
    status(statusId, '链接已选中，请手动复制。');
  }
}
$('copyReceipt').addEventListener('click', () => copy('receiptLink','pageStatus'));
$('checkReceipt').addEventListener('click', () => { if (state.receipt) openReceipt(state.receipt); });

$('bookingForm').addEventListener('submit', async event => {
  event.preventDefault();
  const slot = state.selected;
  if (writing || !slot || !state.session || state.calendar?.state !== 'ready') return;
  const details = { p_nick: $('nick').value.trim(), p_place: $('place').value.trim(), p_reason: $('reason').value.trim() };
  if (Object.values(details).some(value => !value)) {
    status('bookingStatus','请填写昵称、地点和事由。',true);
    return;
  }
  writing = true;
  renderBooking();
  status('bookingStatus', '正在提交…');
  try {
    if (slot.queue) {
      await rpc('booking_v9_queue', {p_share:share,p_id:slot.id,...details});
    } else {
      const args = {p_share:share,p_day:slot.day,p_s:slot.s,p_e:slot.e,...details};
      const signature = JSON.stringify(args);
      if (state.booking?.signature !== signature) state.booking = {signature,token:secureToken()};
      const token = await rpc('booking_v9_book', {...args,p_token:state.booking.token});
      state.booking = null;
      void openReceipt(token, true);
    }
    state.selected = null;
    $('bookingForm').reset();
    status('bookingStatus', slot.queue ? '插队申请已提交，可在「我的日程」的插队记录中查看状态。' : '预约成功，双方都能在个人日程中查看。');
    await Promise.all([loadCalendar(),loadCenter()]);
  } catch (error) {
    status('bookingStatus', friendly(error), true);
    if (slot.queue && error.code === 'P0001') await loadCalendar({preserveBookingStatus:true});
    if (!slot.queue && state.booking && !error.status) void openReceipt(state.booking.token, true);
  } finally {
    writing = false;
    renderBooking();
  }
});

const recordText = row => range(row.day,row.s,row.e) + '\n昵称：' + row.nick +
  '\n地点：' + (row.place || '旧记录未填写') + '\n事由：' + row.reason;
function renderCenter() {
  const center = state.center;
  if (!center) return;
  $('shareBox').hidden = !center.share;
  $('share').textContent = center.share ? '复制预约链接' : '生成预约链接';
  if (center.share) {
    const url = new URL(location.pathname,location.origin);
    url.searchParams.set('host',center.share);
    $('shareLink').value = url.href;
  }
  const records = $('records');
  const history = $('history');
  const queueHistory = $('queueHistory');
  const competitions = $('competitions');
  const windows = $('windows');
  const inbox = $('inbox');
  const readInbox = $('readInbox');
  for (const element of [records, history, queueHistory, competitions, windows, inbox, readInbox]) element.replaceChildren();
  for (const row of center.bookings) {
    const upcoming = minuteAt(row.day,row.e) > Date.now();
    const cancellable = minuteAt(row.day,row.s) > Date.now();
    const direction = row.incoming ? '别人约我' : '我约别人';
    card(upcoming ? records : history, direction + (upcoming ? '' : ' · 已结束') + '\n' + recordText(row),
      cancellable ? [['取消预约', () => cancelBooking(row)]] : []);
  }
  for (const row of center.history) {
    card(history, (row.cancel_reason === '被人插队' ? '预约失败回执' : '已取消') + '\n' + recordText(row) + '\n原因：' + row.cancel_reason);
  }
  for (const row of center.queue) {
    const labels = {pending:'待审批',approved:'已获选',failed:'预约失败回执',withdrawn:'已撤回'};
    const actions = row.status === 'pending' ? [['撤回申请', () => mutate('booking_v9_withdraw', {p_id:row.id},'scheduleStatus','已撤回申请。')]] : [];
    card(queueHistory, '插队 · ' + (labels[row.status] || row.status) + '\n' + recordText(row) +
      (row.detail ? '\n' + (row.status === 'failed' ? '原因：' : '') + row.detail : ''), actions);
  }
  $('competitionsBox').hidden = !center.competitions.length;
  for (const item of center.competitions) {
    const {booking,candidates} = item;
    card(competitions,'原预约人\n' + recordText(booking), [['保留原预约', () => decide(booking.id,0)]]);
    for (const candidate of candidates) {
      card(competitions,'候选人\n' + recordText(candidate), [['选择此人', () => decide(booking.id,candidate.id)]]);
    }
  }
  for (const window of center.windows) {
    card(windows,range(window.day,window.s,window.e), [['关闭时段', () => {
      if (confirm('关闭这个开放时段？已经确认的约见仍会保留。')) {
        mutate('booking_v9_close',{p_id:window.id},'availabilityStatus','已关闭时段。');
      }
    }]]);
  }
  let unreadCount = 0;
  for (const item of center.messages) {
    if (!item.read_at) unreadCount++;
    card(item.read_at ? readInbox : inbox, item.body + '\n' + new Date(item.created_at).toLocaleString('zh-CN',{timeZone:zone}));
  }
  $('inboxCount').textContent = unreadCount;
  for (const id of ['inboxCount','navUnread','inboxActions']) $(id).hidden = unreadCount === 0;
  $('readInboxBox').hidden = !readInbox.children.length;
  for (const [root, empty] of [[records,'暂无即将开始的安排。'], [history,'暂无历史日程。'],
    [queueHistory,'暂无插队记录。'], [windows,'还没有开放时段。可以在上方设置。'], [inbox,'暂无未读消息。']]) {
    if (!root.children.length) root.textContent = empty;
  }
}
async function loadCenter(showProgress = false) {
  const version = ++centerVersion;
  if (!state.session) return;
  if (!state.center) $('records').textContent = '正在读取个人日程…';
  if (showProgress) status('scheduleStatus','正在刷新个人日程…');
  try {
    const center = await rpc('booking_v9_center');
    if (version !== centerVersion) return;
    state.center = center;
    renderCenter();
    if (showProgress) status('scheduleStatus','');
  } catch (error) {
    if (version !== centerVersion) return;
    status('scheduleStatus',friendly(error),true);
    if (!state.center) status('accountStatus',friendly(error),true);
  }
}
async function mutate(name, args, target, success) {
  if (writing || authBusy) return;
  writing = true;
  renderBooking();
  status(target,'正在保存…');
  try {
    await rpc(name,args);
    status(target,success);
    await Promise.all([loadCenter(),loadCalendar()]);
  } catch (error) {
    status(target,friendly(error),true);
  } finally {
    writing = false;
    renderBooking();
  }
}
function cancelBooking(row) {
  const reason = prompt('请填写取消原因（1至300字）。');
  if (reason?.trim() && confirm('确认取消这个预约？')) {
    mutate('booking_v9_cancel',{p_id:row.id,p_reason:reason.trim()},'scheduleStatus','预约已取消。');
  }
}
function decide(id, winner) {
  if (confirm('确认最终人选？其他候选人会收到结果通知。')) {
    mutate('booking_v9_decide',{p_id:id,p_winner:winner},'scheduleStatus','已完成审批。');
  }
}
$('refreshCenter').addEventListener('click',() => loadCenter(true));
$('readMessages').addEventListener('click',() => mutate('booking_v9_read',{},'inboxStatus','消息已标为已读。'));
$('claim').addEventListener('click',() => {
  const raw = prompt('粘贴旧预约查询链接或凭证。')?.trim();
  if (!raw) return;
  let token = raw;
  try { token = new URLSearchParams(new URL(raw).hash.slice(1)).get('booking'); } catch {}
  if (!isUUID(token)) { status('scheduleStatus','凭证格式不正确。',true); return; }
  mutate('booking_v9_claim',{p_token:token},'scheduleStatus','已绑定旧预约。');
});
$('openDay').addEventListener('change',() => {
  $('endDay').min = $('openDay').value;
  if ($('endDay').value < $('openDay').value) $('endDay').value = $('openDay').value;
});
$('openForm').addEventListener('submit',event => {
  event.preventDefault();
  mutate('booking_v9_open',{
    p_day:$('openDay').value,p_s:Number($('openStart').value),
    p_end_day:$('endDay').value,p_e:Number($('openEnd').value)
  },'availabilityStatus','已保存开放时段，其他人可通过你的预约链接查看。');
});
$('share').addEventListener('click',async () => {
  if (!state.center?.share) await mutate('booking_v9_share',{},'availabilityStatus','已生成预约链接。');
  if (state.center?.share) await copy('shareLink','availabilityStatus');
});
renderView();
begin();
