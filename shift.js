'use strict';

const API = 'https://script.google.com/macros/s/AKfycbzY3318eDZ3vZ8cyrwbfN5D5OGMrfoW8pj6QZ4s2w5-b2bAJeej57oPsaX8Y92R2aSzsw/exec';
const LIFF_ID = '2013329727-QzcHqmJa';
const get = id => document.getElementById(id);
const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
const selectedDates = {off: new Set(), work: new Set()};
let mode = 'off';
let application;
let applicationDraft;
let submittingApplication = false;
let editable;
let editableWeeks = [];
let bulkEditing = false;
const bulkSelection = new Map();
const bulkDraft = new Map();
let publishedSchedule;
let publishedWeeks = [];
let weekIndex = 0;
const firstVisibleWeek = {'2027-01': 1};
let attemptedApplication;
let attemptedChange;
let broadcastDraft;
let activeStaffPage;
let pageRequest = 0;
let pendingActions = 0;
let editableScheduleDates = [];
const readActions = new Set(['bootstrap', 'load', 'view', 'adminList', 'adminView', 'adminRecoveryStatus']);

function notice(message, failed = false, target = 'status') {
  get(target).textContent = message;
  get(target).dataset.kind = failed ? 'error' : '';
}

async function call(action, fields = {}) {
  const token = liff.getIDToken();
  if (!token) throw Error('LINEから開き直してログインしてください。');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), readActions.has(action) ? 18000 : 45000);
  let result;
  try {
    const response = await fetch(API, {
      method: 'POST',
      credentials: 'omit',
      headers: {'Content-Type': 'text/plain;charset=UTF-8'},
      body: JSON.stringify({action, idToken: token, ...fields}),
      signal: controller.signal,
    });
    if (!response.ok) throw Error('HTTP ' + response.status);
    result = await response.json();
    if (typeof result?.ok !== 'boolean') throw Error('Invalid response');
  } catch (error) {
    const message = controller.signal.aborted ? '通信に時間がかかっています。' : '通信結果を確認できませんでした。';
    throw Object.assign(Error(message), {retryable: true});
  } finally {
    clearTimeout(timeout);
  }
  if (!result.ok) throw Error(result.message);
  return result.result;
}

function options(element, list, label, value, selected) {
  element.replaceChildren(...list.map(item => new Option(label(item), value(item))));
  if (selected !== undefined) element.value = selected;
}

async function busy(button, task, target = 'feedback') {
  pendingActions++;
  button.disabled = true;
  notice('', false, target);
  try {
    await task();
  } catch (error) {
    notice(error.message || '処理に失敗しました。', true, target);
  } finally {
    button.disabled = false;
    pendingActions--;
  }
}

function drawCalendar() {
  get('off').setAttribute('aria-pressed', String(mode === 'off'));
  get('work').setAttribute('aria-pressed', String(mode === 'work'));
  get('calendar').dataset.mode = mode;
  get('help').textContent = mode === 'off' ? '休みたい日を選んでください。希望なしでも送信できます。' :
    '日曜・月曜のうち、出勤したい日を選んでください。';
  get('count').textContent = '休み希望 ' + selectedDates.off.size + '日 ／ 追加出勤 ' + selectedDates.work.size + '日';
  for (const button of get('calendar').querySelectorAll('button')) {
    button.disabled = mode === 'work' && button.dataset.optIn !== 'true';
    button.setAttribute('aria-pressed', String(selectedDates[mode].has(button.dataset.day)));
    button.setAttribute('aria-label', button.dataset.day + (mode === 'off' ? ' 休み希望' : ' 追加出勤'));
  }
}

function applicationBody() {
  return {key: application.key, off: [...selectedDates.off].sort(),
    work: [...selectedDates.work].sort(), other: get('other').value.trim()};
}

function hasApplicationChanges(body) {
  const saved = application.submission;
  const baseline = {key: application.key, off: [...(saved?.off ?? [])].sort(),
    work: [...(saved?.work ?? [])].sort(), other: (saved?.other ?? '').trim()};
  return JSON.stringify(body) !== JSON.stringify(baseline);
}

function showApplicationState() {
  const saved = Boolean(application.submission);
  const dirty = hasApplicationChanges(applicationBody());
  const state = get('application-submission');
  state.dataset.state = dirty ? 'draft' : saved ? 'submitted' : 'new';
  state.textContent = dirty ? '未送信の変更があります' : saved ? '提出済み' : '未提出';
  const send = get('application-send');
  send.disabled = submittingApplication || (saved && !dirty);
  send.textContent = submittingApplication ? '送信結果を確認中…' :
    !dirty ? (saved ? '提出済み' : '希望なしで提出') : saved ? '変更を送信' : '希望を送信';
  get('application-restore').hidden = !saved || !dirty;
  get('application-restore').disabled = submittingApplication;
}

function setApplicationInputs(values) {
  for (const kind of ['off', 'work']) {
    selectedDates[kind].clear();
    for (const label of values?.[kind] ?? []) selectedDates[kind].add(label);
  }
  get('other').value = values?.other ?? '';
}

function openApplication(data) {
  application = data;
  const restoreDraft = applicationDraft?.body.key === data.key && applicationDraft?.name === data.name;
  if (!restoreDraft) {
    applicationDraft = undefined;
  }
  if (attemptedApplication?.key !== data.key || attemptedApplication?.name !== data.name) {
    attemptedApplication = undefined;
  }
  setApplicationInputs(restoreDraft ? applicationDraft.body : data.submission);
  notice('', false, 'application-feedback');
  get('person').textContent = data.name + 'さんの希望日カレンダー';
  get('period').textContent = data.key + '分 ／ 締切 ' + data.deadline + '（日本時間）';
  const calendar = get('calendar');
  calendar.replaceChildren();
  for (const weekday of weekdays) {
    const cell = document.createElement('span');
    cell.textContent = weekday;
    calendar.append(cell);
  }
  for (let i = 0; i < data.days[0].weekday; i++) calendar.append(document.createElement('span'));
  for (const day of data.days) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'date';
    button.textContent = day.date;
    button.dataset.day = day.label;
    button.dataset.optIn = String(day.optIn);
    button.addEventListener('click', () => {
      const dates = selectedDates[mode];
      if (!dates.delete(day.label)) {
        dates.add(day.label);
        selectedDates[mode === 'off' ? 'work' : 'off'].delete(day.label);
      }
      drawCalendar();
      showApplicationState();
    });
    calendar.append(button);
  }
  drawCalendar();
  showApplicationState();
  get('application').hidden = false;
}

function requestId(previous, body) {
  const content = JSON.stringify(body);
  return previous?.content === content ? previous : {content, id: crypto.randomUUID()};
}

function scheduleWeeks(days) {
  const leading = (days[0].weekday + 6) % 7;
  return Array.from({length: Math.ceil((leading + days.length) / 7)}, (_, week) =>
    Array.from({length: 7}, (_, offset) => week * 7 + offset - leading));
}

function initialWeek(data) {
  const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Tokyo', year: 'numeric',
    month: '2-digit', day: '2-digit'}).formatToParts(new Date());
  const part = type => today.find(item => item.type === type).value;
  if (data.key !== part('year') + '-' + part('month')) return 0;
  const leading = (data.days[0].weekday + 6) % 7;
  return Math.floor((leading + Number(part('day')) - 1) / 7);
}

function showWeek(data, weeks, index, first, prefix = '') {
  const columns = weeks[index];
  const month = Number(data.key.split('-')[1]);
  const days = columns.map(column => data.days[column]).filter(Boolean);
  get(prefix + 'week-range').textContent = month + '/' + days[0].date + '〜' +
    month + '/' + days.at(-1).date + '（第' + (index + 1) + '週）';
  get(prefix + 'previous-week').disabled = index === first;
  get(prefix + 'next-week').disabled = index === weeks.length - 1;
  return columns;
}

function drawSchedule(data) {
  publishedSchedule = data;
  get('viewer').hidden = false;
  options(get('view-month'), data.months, String, String, data.key);
  if (!data.key || !data.days?.length) {
    publishedWeeks = [];
    get('week-controls').hidden = true;
    get('week-range').textContent = '';
    get('schedule').textContent = '公開済みのシフトがありません。';
    return;
  }

  publishedWeeks = scheduleWeeks(data.days);
  weekIndex = Math.min(Math.max(firstVisibleWeek[data.key] ?? 0, initialWeek(data)), publishedWeeks.length - 1);
  get('week-controls').hidden = false;
  drawPublishedWeek();
}

function drawPublishedWeek() {
  const columns = showWeek(publishedSchedule, publishedWeeks, weekIndex, firstVisibleWeek[publishedSchedule.key] ?? 0);
  drawWeekTable(publishedSchedule, columns, 'schedule', 'week-range');
}

function drawWeekTable(data, columns, target, rangeId, shiftButton) {
  const {key, days, rows, holidays} = data;
  const month = Number(key.split('-')[1]);
  const table = document.createElement('table');
  table.className = 'weekly-schedule';
  table.setAttribute('aria-labelledby', rangeId);
  const head = table.createTHead().insertRow();
  const body = table.createTBody();
  function heading(row, label, scope) {
    const cell = document.createElement('th');
    cell.setAttribute('scope', scope);
    cell.textContent = label;
    row.append(cell);
    return cell;
  }

  heading(head, 'スタッフ', 'col');
  columns.forEach((index, dayIndex) => {
    const day = days[index];
    const cell = heading(head, weekdays[(dayIndex + 1) % 7], 'col');
    if (dayIndex === 5) cell.className = 'saturday';
    if (dayIndex === 6) cell.className = 'sunday';
    if (day) {
      const date = document.createElement('span');
      date.textContent = month + '/' + day.date;
      cell.prepend(date);
    } else cell.classList.add('outside-month');
  });

  const cargo = body.insertRow();
  heading(cargo, '荷物', 'row');
  for (const index of columns) {
    const cell = cargo.insertCell();
    cell.textContent = holidays[index] || '';
    if (!days[index]) cell.className = 'outside-month';
    else if (cell.textContent) cell.className = 'cargo-holiday';
  }
  for (const person of rows) {
    const row = body.insertRow();
    row.className = 'staff-shifts';
    heading(row, person.name, 'row');
    for (const index of columns) {
      const cell = row.insertCell();
      if (!days[index]) {
        cell.className = 'outside-month';
        continue;
      }
      const value = person.shifts[index] || '休';
      cell.className = ['休', '×', '希望休'].includes(value) ? 'shift-off' : 'shift-work';
      if (shiftButton) {
        cell.classList.add('editable-shift');
        cell.append(shiftButton(person, days[index], value));
      } else {
        cell.textContent = value;
      }
    }
  }
  const container = get(target);
  container.replaceChildren(table);
  container.scrollTop = 0;
  container.scrollLeft = 0;
}

const userStatusLabel = {pending: '承認待ち', approved: '承認済み', stopped: '停止中'};

function drawUsers(data, selectedId) {
  const list = get('users');
  const pendingCount = data.users.filter(user => user.status === 'pending').length;
  const pendingBadge = get('pending-approvals');
  pendingBadge.hidden = pendingCount === 0;
  pendingBadge.textContent = pendingCount ? pendingCount + '件' : '';
  const usersTab = get('tab-users');
  if (pendingCount) usersTab.setAttribute('aria-label', '利用者と権限、承認待ち' + pendingCount + '件');
  else usersTab.removeAttribute('aria-label');

  list.replaceChildren();
  const message = document.createElement('p');
  message.id = 'user-feedback';
  message.setAttribute('role', 'status');
  if (!data.users.length) {
    list.textContent = '利用申請はありません。';
    list.append(message);
    return;
  }

  const label = document.createElement('label');
  const select = document.createElement('select');
  select.id = 'managed-user';
  label.htmlFor = select.id;
  label.textContent = '利用者を選択';
  const selected = data.users.find(user => user.id === selectedId)
    || data.users.find(user => user.status === 'pending') || data.users[0];
  options(select, data.users, user => user.requested + '（' + userStatusLabel[user.status] + '）',
    user => user.id, selected.id);

  const details = document.createElement('div');
  list.append(label, select, details, message);
  const showSelection = () => {
    notice('', false, message.id);
    const user = data.users.find(entry => entry.id === select.value);
    if (!user) return;
    details.replaceChildren(userPermissionForm(user, data.staff, select, message.id));
  };
  select.addEventListener('change', showSelection);
  showSelection();
}

function closeDriverConfirmation() {
  get('confirm-driver-removal').hidden = true;
  const review = get('review-driver-removal');
  review.hidden = false;
  review.disabled = !get('driver-to-remove').value;
}

function drawDriverSettings(staff) {
  options(get('driver-to-remove'), [{key: '', name: 'ドライバーを選択'}, ...staff],
    person => person.name, person => person.key, '');
  closeDriverConfirmation();
}

function workPreference(group) {
  const role = group.querySelector('[name="role"]').value;
  if (!role) throw Error('希望する稼働区分を選んでください。');
  if (role !== '仕分け') return {role};
  const from = group.querySelector('[name="from"]').value;
  const to = group.querySelector('[name="to"]').value;
  if (!from || !to || from === to) throw Error('希望の開始時刻と終了時刻を確認してください。');
  return {role, from, to};
}

function updateWarehouseHours(group) {
  const warehouse = group.querySelector('[name="role"]').value === '仕分け';
  group.querySelector('[data-work-hours]').hidden = !warehouse;
  group.querySelector('[name="from"]').disabled = !warehouse;
  group.querySelector('[name="to"]').disabled = !warehouse;
}

function userPermissionForm(user, staffList, userSelect, feedbackId) {
  const item = document.createElement('fieldset');
  const title = document.createElement('legend');
  title.textContent = user.requested + ' ／ ' + user.display;
  const info = document.createElement('p');
  info.textContent = userStatusLabel[user.status];
  const requested = !user.requestScope || user.requestScope === 'both'
    ? ['apply', 'view'] : user.requestScope.split(',');
  if (user.status === 'pending') {
    const names = {apply: 'シフト申請', view: 'シフト確認', admin: '管理者ページ'};
    const preference = user.preference?.role === '午前' ? 'AM' : user.preference?.role;
    if (preference) info.textContent += ' ／ ' + preference;
    info.textContent += ' ／ 希望機能 ' + requested.map(key => names[key]).filter(Boolean).join('・');
  }
  const staff = document.createElement('select');
  const autoOption = '__new_driver__';
  staff.setAttribute('aria-label', user.requested + 'に割り当てるスタッフ');
  staff.append(new Option('登録済みスタッフを選択', ''));
  staff.append(new Option('申請者を新規ドライバーとして登録', autoOption));
  for (const person of staffList) staff.append(new Option(person.name, person.key));
  const requestedKey = user.requested.normalize('NFKC').replace(/\s/gu, '');
  const match = staffList.find(person => person.key === requestedKey);
  staff.value = staffList.find(person => person.key === user.staff)?.key || match?.key || '';
  const preferences = get('request-preferences').cloneNode(true);
  preferences.removeAttribute('id');
  for (const field of preferences.querySelectorAll('[name]')) {
    field.value = user.preference?.[field.getAttribute('name')] || '';
  }
  preferences.querySelector('[name="role"]').addEventListener('change', () => updateWarehouseHours(preferences));
  updateWarehouseHours(preferences);
  if (!staff.value && user.status !== 'stopped' && user.preference?.role) {
    staff.value = autoOption;
  }
  const staffHelp = document.createElement('p');
  staffHelp.className = 'help';
  const permissions = ['apply', 'view'].map((key, index) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = user.status === 'pending'
      ? requested.includes(key)
      : Boolean(user[key]);
    label.append(input, index === 0 ? ' シフト申請を許可' : ' シフト確認を許可');
    return {label, input};
  });
  const deputyLabel = document.createElement('label');
  const deputy = document.createElement('input');
  deputy.type = 'checkbox';
  deputy.checked = user.deputy === true;
  deputyLabel.append(deputy, ' 副管理者を許可（シフト修正）');
  const showStaffHelp = () => {
    const registering = staff.value === autoOption && permissions[0].input.checked;
    preferences.hidden = !registering;
    preferences.disabled = !registering;
    staffHelp.textContent = !staff.value && permissions[0].input.checked
      ? '登録済みスタッフを選ぶか、新規ドライバーとして登録してください。'
      : '';
  };
  staff.addEventListener('change', showStaffHelp);
  permissions[0].input.addEventListener('change', showStaffHelp);
  showStaffHelp();
  const save = document.createElement('button');
  save.className = 'primary';
  save.textContent = user.status === 'approved' ? '権限を更新' : '利用を承認';
  const stop = document.createElement('button');
  stop.className = 'secondary';
  stop.textContent = '利用を停止';
  stop.disabled = user.status === 'stopped';
  const update = (button, status) => busy(button, async () => {
    item.disabled = true;
    userSelect.disabled = true;
    try {
      const apply = status === 'approved' && permissions[0].input.checked;
      const autoStaff = apply && staff.value === autoOption;
      const preference = autoStaff ? workPreference(preferences) : undefined;
      const result = await call('adminUser', {userId: user.id, status, staff: staff.value === autoOption ? '' : staff.value,
        apply, view: permissions[1].input.checked, deputy: deputy.checked, includeRoster: true, ...(autoStaff && {autoStaff, preference})});
      const data = result.roster ?? await call('adminList');
      drawUsers(data, user.id);
      if (autoStaff) drawDriverSettings(data.staff);
      notice(status === 'stopped' ? '利用を停止しました。' :
        user.status === 'approved' ? '権限を更新しました。' : '利用を承認しました。', false, feedbackId);
    } finally {
      item.disabled = false;
      userSelect.disabled = false;
    }
  }, feedbackId);
  save.addEventListener('click', () => update(save, 'approved'));
  stop.addEventListener('click', () => update(stop, 'stopped'));
  item.append(title, info, staff, staffHelp, ...permissions.map(entry => entry.label), deputyLabel, preferences, save);
  if (user.status === 'stopped') {
    const remove = document.createElement('button');
    remove.className = 'secondary danger';
    remove.textContent = '利用者を削除';
    const confirmation = document.createElement('div');
    confirmation.hidden = true;
    const prompt = document.createElement('p');
    prompt.textContent = '「' + user.requested + '」のLINE利用登録を削除しますか？';
    const confirm = document.createElement('button');
    confirm.className = 'secondary danger';
    confirm.textContent = '削除する';
    const cancel = document.createElement('button');
    cancel.className = 'secondary';
    cancel.textContent = 'キャンセル';
    remove.addEventListener('click', () => {
      confirmation.hidden = false;
      remove.hidden = true;
      save.disabled = true;
      cancel.focus();
    });
    cancel.addEventListener('click', () => {
      confirmation.hidden = true;
      remove.hidden = false;
      save.disabled = false;
      remove.focus();
    });
    confirm.addEventListener('click', () => busy(confirm, async () => {
      item.disabled = true;
      userSelect.disabled = true;
      try {
        const data = await call('adminRemoveUser', {userId: user.id});
        drawUsers(data);
        notice('LINE利用者を削除しました。', false, feedbackId);
        get('managed-user')?.focus();
      } finally {
        item.disabled = false;
        userSelect.disabled = false;
      }
    }, feedbackId));
    confirmation.append(prompt, confirm, cancel);
    item.append(remove, confirmation);
  } else {
    item.append(stop);
  }
  return item;
}

function selectedCell() {
  return editable?.rows.find(row => row.key === get('edit-staff').value)?.shifts[Number(get('edit-day').value) - 1] || '';
}

function editorWeek() {
  return editableWeeks.findIndex(columns => columns.includes(Number(get('edit-day').value) - 1));
}

function drawEditorWeek() {
  const columns = showWeek(editable, editableWeeks, editorWeek(), 0, 'edit-');
  const selectedStaff = get('edit-staff').value;
  const selectedDay = Number(get('edit-day').value);
  drawWeekTable(editable, columns, 'edit-schedule', 'edit-week-range', (person, day, value) => {
    const key = JSON.stringify([person.key, day.date]);
    const draft = bulkDraft.get(key);
    const shown = draft ? draft.value || '休' : value;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = shown;
    button.setAttribute('aria-label', person.name + ' ' + Number(editable.key.slice(-2)) + '月' + day.date + '日 ' + shown +
      (draft ? ' 未保存' : ''));
    button.toggleAttribute('data-draft', Boolean(draft));
    button.setAttribute('aria-pressed', String(bulkEditing ? bulkSelection.has(key) :
      person.key === selectedStaff && day.date === selectedDay));
    button.addEventListener('click', () => {
      if (bulkEditing) {
        if (!bulkSelection.delete(key)) {
          bulkSelection.set(key, {staff: person.key, day: day.date, before: person.shifts[day.date - 1] || ''});
        }
        button.setAttribute('aria-pressed', String(bulkSelection.has(key)));
        updateBulkControls();
        return;
      }
      get('edit-staff').value = person.key;
      get('edit-day').value = String(day.date);
      selectEditorCell();
      get('edit-value').focus();
    });
    return button;
  });
}

function updateBulkControls() {
  get('bulk-count').textContent = bulkSelection.size + 'マス選択中 ／ 未保存 ' + bulkDraft.size + '件';
  get('bulk-stage').disabled = !bulkSelection.size;
  get('bulk-clear').disabled = !bulkDraft.size && !bulkSelection.size;
  get('bulk-save').disabled = !bulkDraft.size || Boolean(bulkSelection.size);
}

function setBulkMode(active) {
  bulkEditing = active;
  get('bulk-mode').setAttribute('aria-pressed', String(active));
  get('single-shift').hidden = active;
  get('single-shift-value').hidden = active;
  get('bulk-shifts').hidden = !active;
  get('edit-help').textContent = active
    ? '複数のマスを選び、同じ勤務内容を「変更を追加」で登録します。勤務内容ごとに繰り返し、最後にまとめて反映できます。'
    : '表で修正したい勤務を選んでください。';
  updateBulkControls();
  drawEditorWeek();
}

function selectEditorCell() {
  get('edit-value').value = selectedCell();
  notice('', false, 'edit-feedback');
  drawEditorWeek();
}

function drawEditor(data, selection = {}) {
  editable = data;
  get('change').hidden = !editable?.key || !editable.rows?.length || !editable.days?.length;
  get('no-edit').hidden = !get('change').hidden;
  if (get('change').hidden) return;
  editableWeeks = scheduleWeeks(editable.days);
  const first = Math.max(firstVisibleWeek[editable.key] ?? 0, initialWeek(editable));
  const firstDay = editableWeeks[Math.min(first, editableWeeks.length - 1)].find(column => editable.days[column]);
  options(get('edit-month'), editable.months, String, String, editable.key);
  options(get('edit-staff'), editable.rows, row => row.name, row => row.key,
    editable.rows.some(row => row.key === selection.staff) ? selection.staff : editable.rows[0].key);
  options(get('edit-day'), editable.days, day => day.date + '日（' + weekdays[day.weekday] + '）',
    day => day.date, String(selection.day ?? editable.days[firstDay].date));
  get('edit-value').value = selectedCell();
  drawEditorWeek();
}

function lockEditor(locked) {
  get('edit-month').disabled = locked;
  get('edit-fields').disabled = locked;
}

function requestedRoute() {
  const route = new URL(location.href).searchParams.get('page');
  return ['apply', 'view', 'admin'].includes(route) ? route : 'request';
}

async function start() {
  await liff.init({liffId: LIFF_ID});
  const requestedPage = requestedRoute();
  if (!liff.isLoggedIn()) {
    notice('シフト管理にはLINEログインが必要です。');
    get('login').hidden = false;
    get('login-button').onclick = () => liff.login({redirectUri: location.origin + location.pathname +
      '?page=' + requestedPage});
    return;
  }
  await loadPage(requestedPage);
}

async function loadPage(requestedPage) {
  const request = ++pageRequest;
  if (!get('application').hidden && application) {
    const body = applicationBody();
    applicationDraft = hasApplicationChanges(body) ? {name: application.name, body} : undefined;
  }
  get('application').hidden = true;
  get('viewer').hidden = true;
  get('request').hidden = true;
  get('page-retry').hidden = true;
  notice('シフト情報を読み込み中…');
  let self;
  try {
    self = await call('bootstrap', {page: requestedPage});
    if (requestedPage === 'admin' && self.pageError) throw Error(self.pageError);
  } catch (error) {
    if (request !== pageRequest) return;
    get('navigation').hidden = true;
    if (requestedPage === 'admin' && !error.retryable) {
      const recovery = await call('adminRecoveryStatus').catch(() => null);
      if (recovery?.issues.length) {
        drawRecovery(recovery);
        get('admin').hidden = false;
      }
    }
    throw error;
  }
  if (request !== pageRequest) return;
  if (!self.apply) {
    applicationDraft = undefined;
    attemptedApplication = undefined;
  }
  notice('');
  const pages = ['apply', 'view', 'admin'];
  const allowed = pages.filter(page => self[page]);
  const page = requestedPage === 'request' ? allowed[0] : requestedPage;
  activeStaffPage = ['apply', 'view'].includes(page) && self[page] ? page : undefined;
  get('navigation').hidden = allowed.length === 0;
  for (const destination of pages) {
    const link = get(destination + '-link');
    link.hidden = !self[destination];
    if (destination === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (allowed.length === 0) {
    if (self.status === 'new') {
      get('request').hidden = false;
      return;
    }
    notice(self.status === 'pending' ? '管理者の承認待ちです。' : '利用が停止されています。');
    return;
  }
  if (self.pageError) throw Error(self.pageError);
  if (page === 'admin') {
    if (!self.admin) throw Error('管理者権限がありません。');
    openManagement(self.management ?? await call('adminList', {includeSchedule: true}));
    return;
  }
  if (page === 'view') {
    if (!self.view) throw Error('シフト確認の権限がありません。');
    drawSchedule(self.schedule);
    return;
  }
  if (!self.apply) throw Error('シフト申請の権限がありません。');
  openApplication(self.application);
}

function reportPageError(error) {
  notice(error.message || 'LINEから開き直してください。', true);
  get('page-retry').hidden = !error.retryable;
}

get('page-retry').addEventListener('click', () => loadPage(requestedRoute()).catch(reportPageError));

for (const page of ['apply', 'view']) {
  get(page + '-link').addEventListener('click', event => {
    if (!activeStaffPage || event.defaultPrevented || event.button > 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (pendingActions) return;
    if (requestedRoute() === page) return;
    history.pushState(null, '', event.currentTarget.getAttribute('href'));
    loadPage(page).catch(reportPageError);
  });
}

window.addEventListener('popstate', () => {
  const page = requestedRoute();
  if (!activeStaffPage || pendingActions || page === 'admin') {
    location.reload();
    return;
  }
  loadPage(page).catch(reportPageError);
});

get('request-open').addEventListener('click', () => {
  get('request-open').hidden = true;
  get('request-form').hidden = false;
  get('requested-name').focus();
});
const applicantPreferences = get('request-preferences');
applicantPreferences.querySelector('[name="role"]').addEventListener('change', () => updateWarehouseHours(applicantPreferences));
for (const value of ['off', 'work']) get(value).addEventListener('click', () => {
  mode = value;
  drawCalendar();
});
get('request-form').addEventListener('submit', event => {
  event.preventDefault();
  busy(event.submitter, async () => {
    const chosen = ['apply', 'view', 'admin'].filter(key => get('request-' + key).checked);
    if (!chosen.length) throw Error('利用したい機能を1つ以上選んでください。');
    const preference = workPreference(applicantPreferences);
    const result = await call('request', {name: get('requested-name').value, accessForm: true,
      requestScope: chosen.join(','), preference});
    get('request').hidden = true;
    notice(result.status === 'pending' ? '管理者に利用申請を送りました。' : '利用状況を確認するため画面を開き直してください。');
  }, 'status');
});
get('other').addEventListener('input', showApplicationState);
get('application-restore').addEventListener('click', () => {
  setApplicationInputs(application.submission);
  attemptedApplication = undefined;
  notice('', false, 'application-feedback');
  drawCalendar();
  showApplicationState();
});
get('application').addEventListener('submit', async event => {
  event.preventDefault();
  const send = get('application-send');
  if (send.disabled) return;
  const body = applicationBody();
  submittingApplication = true;
  await busy(send, async () => {
    showApplicationState();
    attemptedApplication = {...requestId(attemptedApplication, body), key: body.key, name: application.name};
    try {
      await call('submit', {...body, requestId: attemptedApplication.id});
    } catch (error) {
      if (error.retryable) {
        throw Error('送信結果を確認できませんでした。入力内容はそのままです。同じ内容で再送信できます。');
      }
      throw error;
    }
    application.submission = body;
    attemptedApplication = undefined;
    applicationDraft = undefined;
    notice('提出を受け付けました。', false, 'application-feedback');
  }, 'application-feedback');
  submittingApplication = false;
  showApplicationState();
});
get('view-month').addEventListener('change', async () => {
  const month = get('view-month');
  const request = pageRequest;
  month.disabled = true;
  notice('', false, 'feedback');
  try {
    const schedule = await call('view', {key: month.value});
    if (request === pageRequest) drawSchedule(schedule);
  } catch (error) {
    if (request === pageRequest) {
      month.value = publishedSchedule?.key || '';
      notice(error.message, true, 'feedback');
    }
  } finally { month.disabled = false; }
});
for (const [id, step] of [['previous-week', -1], ['next-week', 1]]) {
  get(id).addEventListener('click', () => {
    const next = weekIndex + step;
    if (next < (firstVisibleWeek[publishedSchedule?.key] ?? 0) || next >= publishedWeeks.length) return;
    weekIndex = next;
    drawPublishedWeek();
  });
}
const adminTabs = [...get('admin-tabs').querySelectorAll('[role="tab"]')];

function selectAdminTab(selected) {
  for (const tab of adminTabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    get(tab.getAttribute('aria-controls')).hidden = !active;
  }
}

for (const tab of adminTabs) {
  tab.addEventListener('click', () => selectAdminTab(tab));
  tab.addEventListener('keydown', event => {
    const visible = adminTabs.filter(option => !option.hidden);
    const current = visible.indexOf(tab);
    const indices = {
      ArrowLeft: (current + visible.length - 1) % visible.length,
      ArrowRight: (current + 1) % visible.length,
      Home: 0,
      End: visible.length - 1,
    };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    const selected = visible[indices[event.key]];
    selectAdminTab(selected);
    selected.focus();
  });
}

function openManagement(data) {
  const owner = data.owner === true;
  const noticeTime = owner && data.deadlineNoticeTime;
  get('deadline-notice-settings').hidden = !noticeTime;
  if (noticeTime) get('deadline-notice-time').value = noticeTime;
  editableScheduleDates = owner ? data.scheduleDates ?? [] : [];
  get('schedule-dates-settings').hidden = !editableScheduleDates.length;
  if (editableScheduleDates.length) {
    options(get('schedule-dates-month'), editableScheduleDates, item => item.key, item => item.key,
      editableScheduleDates[0].key);
    drawScheduleDateSettings();
  }
  for (const tab of adminTabs) tab.hidden = !owner && tab.id !== 'tab-shifts';
  get('admin-tabs').hidden = !owner;
  selectAdminTab(get('tab-shifts'));
  if (owner) {
    drawRecovery(data.recovery);
    drawUsers(data);
    drawDriverSettings(data.staff);
    get('broadcast-form').hidden = data.broadcastAvailable !== true;
    get('broadcast-unavailable').hidden = !get('broadcast-form').hidden;
  }
  drawEditor(data.schedule);
  get('bulk-mode').hidden = data.bulkEditingAvailable !== true;
  get('admin-panel').hidden = false;
  get('admin').hidden = false;
}

get('deadline-notice-form').addEventListener('submit', event => {
  event.preventDefault();
  const save = get('save-deadline-notice');
  if (get('deadline-notice-settings').hidden || save.disabled) return;
  const input = get('deadline-notice-time');
  const time = input.value;
  busy(save, async () => {
    input.disabled = true;
    try {
      const result = await call('adminDeadlineNotice', {time});
      input.value = result.time;
      notice('配信時刻を ' + result.time + '（日本時間）に設定しました。', false, 'deadline-notice-feedback');
    } finally {
      input.disabled = false;
    }
  }, 'deadline-notice-feedback');
});

function drawScheduleDateSettings() {
  const month = get('schedule-dates-month');
  const dates = editableScheduleDates.find(item => item.key === month.value);
  if (!dates) return;
  const noticeDate = get('schedule-notice-date');
  const deadline = get('schedule-deadline-date');
  for (const field of [noticeDate, deadline]) {
    field.min = dates.minDate;
    field.max = dates.maxDate;
  }
  noticeDate.value = dates.noticeDate;
  noticeDate.disabled = dates.noticeSent;
  deadline.value = dates.deadlineDate;
  get('schedule-dates-status').textContent = dates.noticeSent
    ? 'この月の案内は配信処理済みです。' : '配信日と締切日は対象月の前月から選べます。';
}

get('schedule-dates-month').addEventListener('change', () => {
  notice('', false, 'schedule-dates-feedback');
  drawScheduleDateSettings();
});
get('schedule-dates-form').addEventListener('submit', event => {
  event.preventDefault();
  const save = get('save-schedule-dates');
  if (get('schedule-dates-settings').hidden || save.disabled) return;
  const month = get('schedule-dates-month');
  const noticeDate = get('schedule-notice-date');
  const deadline = get('schedule-deadline-date');
  const change = {key: month.value, noticeDate: noticeDate.value, deadlineDate: deadline.value};
  const previous = editableScheduleDates.find(item => item.key === change.key);
  if (!previous) return;
  busy(save, async () => {
    const fields = [month, noticeDate, deadline];
    fields.forEach(field => { field.disabled = true; });
    try {
      const result = await call('adminScheduleDates', change);
      Object.assign(previous, result);
      drawScheduleDateSettings();
      notice(result.key + '分の日程を保存しました。', false, 'schedule-dates-feedback');
    } finally {
      month.disabled = deadline.disabled = false;
      noticeDate.disabled = previous.noticeSent;
    }
  }, 'schedule-dates-feedback');
});

function drawRecovery(data, keepResult = false) {
  const issues = data?.issues ?? [];
  get('recovery-issues').textContent = issues.length
    ? 'エラーのある処理　' + issues.map(issue => issue.label).join('・')
    : '';
  get('repair-system').hidden = !issues.length;
  get('admin-recovery').hidden = !issues.length && !keepResult;
}

get('repair-system').addEventListener('click', event => {
  const button = event.currentTarget;
  if (button.hidden || button.disabled) return;
  busy(button, async () => {
    notice('エラーのある処理を再試行しています…', false, 'recovery-feedback');
    const result = await call('adminRepair');
    drawRecovery(result, true);
    const message = result.issues.length
      ? 'エラーが残っています。表示された項目を確認してください。'
      : result.attempted ? '再試行が完了しました。' : '現在、自動修復が必要なエラーはありません。';
    notice(message, Boolean(result.issues.length), 'recovery-feedback');
  }, 'recovery-feedback');
});

function showBroadcastConfirmation(show) {
  get('broadcast-message').readOnly = show;
  get('broadcast-review').hidden = show;
  get('broadcast-confirmation').hidden = !show;
  get('broadcast-preview').textContent = show ? broadcastDraft.message : '';
}

get('broadcast-review').addEventListener('click', () => {
  const input = get('broadcast-message');
  const message = input.value.trim();
  if (!message) {
    notice('メッセージを入力してください。', true, 'broadcast-feedback');
    input.focus();
    return;
  }
  if (broadcastDraft?.message !== message || Date.now() - broadcastDraft.createdAt >= 20 * 60000) {
    broadcastDraft = {message, requestId: crypto.randomUUID(), createdAt: Date.now()};
  }
  notice('', false, 'broadcast-feedback');
  showBroadcastConfirmation(true);
  get('broadcast-cancel').focus();
});
get('broadcast-cancel').addEventListener('click', () => {
  showBroadcastConfirmation(false);
  get('broadcast-message').focus();
});
get('broadcast-form').addEventListener('submit', event => {
  event.preventDefault();
  const send = get('broadcast-send');
  if (!broadcastDraft || get('broadcast-confirmation').hidden || send.disabled) return;
  busy(send, async () => {
    const cancel = get('broadcast-cancel');
    cancel.disabled = true;
    notice('LINEに送信中…', false, 'broadcast-feedback');
    try {
      await call('adminBroadcast', broadcastDraft);
      broadcastDraft = undefined;
      get('broadcast-message').value = '';
      showBroadcastConfirmation(false);
      notice('LINEが一斉配信を受け付けました。', false, 'broadcast-feedback');
      get('broadcast-message').focus();
    } finally {
      cancel.disabled = false;
    }
  }, 'broadcast-feedback');
});
get('driver-to-remove').addEventListener('change', () => {
  closeDriverConfirmation();
  notice('', false, 'driver-feedback');
});
get('review-driver-removal').addEventListener('click', () => {
  const staff = get('driver-to-remove');
  if (!staff.value) return;
  const name = [...staff.options].find(option => option.value === staff.value).textContent;
  get('driver-removal-prompt').textContent = name + 'さんを今後のシフト作成とシフト申請の対象から外します。';
  get('review-driver-removal').hidden = true;
  get('confirm-driver-removal').hidden = false;
  get('cancel-driver-removal').focus();
});
get('cancel-driver-removal').addEventListener('click', () => {
  closeDriverConfirmation();
  get('review-driver-removal').focus();
});
get('driver-settings').addEventListener('submit', event => {
  event.preventDefault();
  const staff = get('driver-to-remove');
  const cancel = get('cancel-driver-removal');
  if (get('confirm-driver-removal').hidden || !staff.value || staff.disabled) return;
  busy(get('delete-driver'), async () => {
    staff.disabled = true;
    cancel.disabled = true;
    try {
      const data = await call('adminRemoveDriver', {staff: staff.value});
      drawUsers(data, get('managed-user')?.value);
      drawDriverSettings(data.staff);
      notice('ドライバーの登録を削除しました。', false, 'driver-feedback');
    } finally {
      staff.disabled = false;
      cancel.disabled = false;
    }
    staff.focus();
  }, 'driver-feedback');
});
get('edit-month').addEventListener('change', async () => {
  const month = get('edit-month');
  if (bulkDraft.size || bulkSelection.size) {
    month.value = editable.key;
    notice('月を変更する前に、まとめて反映するか選択・変更をクリアしてください。', true, 'edit-feedback');
    return;
  }
  lockEditor(true);
  notice('', false, 'edit-feedback');
  try { drawEditor(await call('adminView', {key: month.value})); }
  catch (error) {
    month.value = editable.key;
    notice(error.message, true, 'edit-feedback');
  } finally { lockEditor(false); }
});
for (const [id, step] of [['edit-previous-week', -1], ['edit-next-week', 1]]) {
  get(id).addEventListener('click', () => {
    const first = editableWeeks[editorWeek() + step]?.find(column => editable.days[column]);
    if (first === undefined) return;
    get('edit-day').value = String(editable.days[first].date);
    selectEditorCell();
  });
}
for (const id of ['edit-staff', 'edit-day']) get(id).addEventListener('change', selectEditorCell);
get('bulk-mode').addEventListener('click', () => {
  notice('', false, 'edit-feedback');
  if (bulkDraft.size || bulkSelection.size) {
    notice('一括修正を閉じる前に、まとめて反映するか選択・変更をクリアしてください。', true, 'edit-feedback');
    return;
  }
  setBulkMode(!bulkEditing);
});
get('bulk-stage').addEventListener('click', () => {
  const value = get('bulk-value').value.trim();
  const next = new Map(bulkDraft);
  for (const [key, cell] of bulkSelection) {
    if (cell.before === value) next.delete(key);
    else next.set(key, {...cell, value});
  }
  if (next.size > 200) {
    notice('一度に反映できるのは200件までです。', true, 'edit-feedback');
    return;
  }
  bulkDraft.clear();
  for (const [key, cell] of next) bulkDraft.set(key, cell);
  bulkSelection.clear();
  get('bulk-value').value = '';
  notice('', false, 'edit-feedback');
  updateBulkControls();
  drawEditorWeek();
});
get('bulk-clear').addEventListener('click', () => {
  bulkSelection.clear();
  bulkDraft.clear();
  get('bulk-value').value = '';
  notice('', false, 'edit-feedback');
  updateBulkControls();
  drawEditorWeek();
});
get('change').addEventListener('submit', event => {
  event.preventDefault();
  if (get('edit-month').disabled) return;
  if (bulkEditing && (!bulkDraft.size || bulkSelection.size)) return;
  const selection = {staff: get('edit-staff').value, day: Number(get('edit-day').value)};
  const count = bulkDraft.size;
  const body = bulkEditing ? {key: editable.key, changes: [...bulkDraft.values()]} :
    {key: editable.key, ...selection, before: selectedCell(), value: get('edit-value').value};
  const target = bulkEditing ? 'bulk-save' : 'save-shift';
  busy(get(target), async () => {
    attemptedChange = requestId(attemptedChange, body);
    lockEditor(true);
    try {
      const action = bulkEditing ? 'adminBatchChange' : 'adminChange';
      const result = await call(action, {...body, requestId: attemptedChange.id, includeSchedule: true});
      const schedule = result.schedule ?? await call('adminView', {key: body.key});
      bulkDraft.clear();
      drawEditor(schedule, selection);
      attemptedChange = undefined;
      const saved = bulkEditing ? (result.count ?? count) + '件のシフトをまとめて更新しました。' : 'シフトを更新しました。';
      const missing = result.notificationMissing ?? [];
      const warning = missing.length ? ' LINE通知先が未設定です（' + missing.join('、') + '）。' : '';
      notice(saved + warning, Boolean(warning), 'edit-feedback');
    } finally { lockEditor(false); }
  }, 'edit-feedback').then(updateBulkControls);
});
get('menu-button').addEventListener('click', event => busy(event.currentTarget, async () => {
  await call('adminMenu');
  notice('公式LINEにリッチメニューを設定しました。', false, 'menu-feedback');
}, 'menu-feedback'));

start().catch(reportPageError);
