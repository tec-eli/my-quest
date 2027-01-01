import {
  paramsFromUrl, urlWithParams, formatJson, formatSize, formatTime, extensionFor,
} from './lib.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const MAX_VISIBLE_CHARS = 500_000;
const IS_MAC = navigator.platform.startsWith('Mac');
const MOD_KEY = IS_MAC ? 'Cmd' : 'Ctrl';

const $ = (selector) => document.querySelector(selector);
const uid = () => crypto.randomUUID();
const clone = (value) => structuredClone(value);

/** Creates an element. `on*` props are listeners; the rest are attributes. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value);
    else if (name === 'value' || name === 'checked') el[name] = value;
    else if (value === true) el.setAttribute(name, '');
    else if (value !== false && value != null) el.setAttribute(name, value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

// ---------------------------------------------------------------- State

const blankRequest = () => ({
  name: 'Untitled',
  method: 'GET',
  url: '',
  params: [],
  headers: [],
  auth: { type: 'none', token: '', user: '', pass: '' },
  body: { type: 'none', text: '', form: [] },
});

let collections = [];
let tabs = [];
let active = null;
let loadFailed = false; // saving would overwrite collections we never read
const openCollections = new Set();

function createTab(draft = blankRequest(), requestId = null) {
  return {
    id: uid(),
    requestId,
    draft,
    saved: JSON.stringify(draft),
    section: 'params',
    view: 'body',
    raw: false,
    response: null,
    savedResponse: null, // the saved response being viewed, if any
    error: null,
    sendId: null,
  };
}

const isDirty = (tab) => JSON.stringify(tab.draft) !== tab.saved;

function findRequest(id) {
  for (const collection of collections) {
    const request = collection.requests.find((r) => r.id === id);
    if (request) return { collection, request };
  }
  return null;
}

async function persist() {
  if (loadFailed) {
    toast('Not saved: your collections could not be loaded. Restart my-quest.');
    return false;
  }
  try {
    await window.api.save(collections);
    return true;
  } catch (err) {
    toast(`Could not save to disk: ${err.message}`);
    return false;
  }
}

// ---------------------------------------------------------------- Overlays

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 4000);
}

/**
 * Modal dialog. Resolves with the form values, or null when cancelled.
 * `other` adds a second action button, which resolves with { other: true }.
 */
function ask({ title, text, fields = [], confirm = 'OK', other = null, danger = false }) {
  const modal = $('#modal');
  return new Promise((resolve) => {
    let result = null;
    const form = h('form', {
      method: 'dialog',
      onsubmit: () => (result = Object.fromEntries(new FormData(form))),
    },
      h('h2', {}, title),
      text && h('p', {}, text),
      fields,
      h('div', { class: 'buttons' },
        h('button', { type: 'button', onclick: () => modal.close() }, 'Cancel'),
        other && h('button', { type: 'button', onclick: () => { result = { other: true }; modal.close(); } }, other),
        h('button', { type: 'submit', class: danger ? 'danger' : 'primary' }, confirm)));
    modal.replaceChildren(form);
    modal.addEventListener('close', () => resolve(result), { once: true });
    modal.showModal();
    form.querySelector('input')?.select();
  });
}

const textField = (label, name, value = '') =>
  h('label', {}, label, h('input', { name, value, required: true, pattern: '.*\\S.*', autocomplete: 'off' }));

async function askName(title, value, confirm = 'Save') {
  const result = await ask({ title, confirm, fields: [textField('Name', 'name', value)] });
  return result?.name.trim() ?? null;
}

function openMenu(x, y, items) {
  const menu = $('#menu');
  menu.replaceChildren(...items.map(([label, action]) =>
    h('button', { role: 'menuitem', onclick: () => { closeMenu(); action(); } }, label)));
  menu.hidden = false;
  menu.style.left = `${Math.min(x, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - menu.offsetHeight - 8)}px`;
  menu.firstChild.focus();
}
const closeMenu = () => ($('#menu').hidden = true);

// ---------------------------------------------------------------- Collections

async function newCollection() {
  const name = await askName('New collection', '', 'Create');
  if (!name) return;
  const collection = { id: uid(), name, requests: [] };
  collections.push(collection);
  openCollections.add(collection.id);
  renderTree();
  await persist();
}

async function renameItem(item, title) {
  const name = await askName(title, item.name);
  if (!name) return;
  item.name = name;
  // An open request has its own copy of the name in its tab.
  for (const tab of tabs.filter((t) => t.requestId === item.id)) {
    tab.draft.name = name;
    tab.saved = JSON.stringify({ ...JSON.parse(tab.saved), name });
  }
  renderTree();
  renderTabs();
  renderTitle();
  await persist();
}

/** Tabs of deleted requests stay open as unsaved drafts. */
function detachTabs(requestIds) {
  for (const tab of tabs) {
    if (!requestIds.includes(tab.requestId)) continue;
    tab.requestId = null;
    tab.savedResponse = null;
    tab.saved = '';
  }
}

async function deleteCollection(collection) {
  const n = collection.requests.length;
  const ok = await ask({
    title: `Delete “${collection.name}”?`,
    text: n ? `This also deletes ${n === 1 ? 'its request' : `its ${n} requests`} and saved responses.` : null,
    confirm: 'Delete',
    danger: true,
  });
  if (!ok) return;
  collections = collections.filter((c) => c !== collection);
  detachTabs(collection.requests.map((r) => r.id));
  renderAll();
  await persist();
}

async function deleteRequest(collection, request) {
  const ok = await ask({
    title: `Delete “${request.name}”?`,
    text: request.responses.length ? 'This also deletes its saved responses.' : null,
    confirm: 'Delete',
    danger: true,
  });
  if (!ok) return;
  collection.requests = collection.requests.filter((r) => r !== request);
  detachTabs([request.id]);
  renderAll();
  await persist();
}

async function duplicateRequest(collection, request) {
  const copy = { ...clone(request), id: uid(), name: `${request.name} (copy)`, responses: [] };
  collection.requests.splice(collection.requests.indexOf(request) + 1, 0, copy);
  openRequest(copy);
  await persist();
}

async function deleteResponse(request, saved) {
  const ok = await ask({ title: `Delete the response “${saved.name}”?`, confirm: 'Delete', danger: true });
  if (!ok) return;
  request.responses = request.responses.filter((r) => r !== saved);
  for (const tab of tabs) if (tab.savedResponse === saved) tab.savedResponse = null;
  renderTree();
  renderResponse();
  await persist();
}

function openRequest(request) {
  let tab = tabs.find((t) => t.requestId === request.id);
  if (!tab) {
    const { id, responses, ...draft } = clone(request);
    tab = createTab(draft, id);
    tab.section = draft.body.type !== 'none' ? 'body' : 'params';
    // Reuse an untouched new tab instead of piling them up.
    if (active && !active.requestId && !isDirty(active) && !active.response && !active.sendId) {
      tabs[tabs.indexOf(active)] = tab;
    } else {
      tabs.push(tab);
    }
  }
  tab.savedResponse = null;
  active = tab;
  renderAll();
}

function openSavedResponse(request, saved) {
  openRequest(request);
  active.savedResponse = saved;
  renderTree();
  renderResponse();
}

function renderTree() {
  const row = (kind, { isActive, isOpen, title, onopen, items }, ...content) => {
    const showMenu = (event) => {
      event.preventDefault();
      event.stopPropagation();
      openMenu(event.clientX, event.clientY, items);
    };
    const more = h('button', {
      class: 'more quiet',
      'aria-label': `Options for ${title}`,
      onclick: (event) => {
        event.stopPropagation();
        const box = more.getBoundingClientRect();
        openMenu(box.left, box.bottom + 2, items);
      },
    }, '⋯');
    return h('div', {
      class: `row ${kind}${isActive ? ' active' : ''}${isOpen ? ' open' : ''}`,
      oncontextmenu: showMenu,
    }, h('button', { class: 'main', title, onclick: onopen }, content), more);
  };

  const nodes = [];
  for (const collection of collections) {
    const isOpen = openCollections.has(collection.id);
    nodes.push(row('collection', {
      isOpen,
      title: collection.name,
      onopen: () => {
        if (!openCollections.delete(collection.id)) openCollections.add(collection.id);
        renderTree();
      },
      items: [
        ['Rename', () => renameItem(collection, 'Rename collection')],
        ['Delete', () => deleteCollection(collection)],
      ],
    },
      h('span', { class: 'arrow' }, '›'),
      h('span', { class: 'label' }, collection.name),
      h('span', { class: 'count' }, String(collection.requests.length))));
    if (!isOpen) continue;

    for (const request of collection.requests) {
      const isCurrent = active?.requestId === request.id;
      nodes.push(row('request', {
        isActive: isCurrent && !active.savedResponse,
        title: request.name,
        onopen: () => openRequest(request),
        items: [
          ['Rename', () => renameItem(request, 'Rename request')],
          ['Duplicate', () => duplicateRequest(collection, request)],
          ['Delete', () => deleteRequest(collection, request)],
        ],
      },
        h('span', { class: `method m-${request.method}` }, request.method),
        h('span', { class: 'label' }, request.name)));

      for (const saved of request.responses) {
        nodes.push(row('saved', {
          isActive: isCurrent && active.savedResponse === saved,
          title: saved.name,
          onopen: () => openSavedResponse(request, saved),
          items: [
            ['Rename', () => renameItem(saved, 'Rename response')],
            ['Delete', () => deleteResponse(request, saved)],
          ],
        }, h('span', { class: 'label' }, saved.name)));
      }
    }
  }
  if (!nodes.length) {
    nodes.push(h('div', { class: 'empty' },
      'No collections yet. Create one, or build a request and save it.'));
  }
  $('#tree').replaceChildren(...nodes);
}

// ---------------------------------------------------------------- Tabs

function newTab() {
  active = createTab();
  tabs.push(active);
  renderAll();
  $('#url').focus();
}

async function closeTab(tab) {
  if (isDirty(tab)) {
    const ok = await ask({
      title: `Close “${tab.draft.name}” without saving?`,
      text: 'The changes in this tab will be lost.',
      confirm: 'Close without saving',
      danger: true,
    });
    if (!ok) return;
  }
  const index = tabs.indexOf(tab);
  if (index < 0) return;
  if (tab.sendId) window.api.cancel(tab.sendId);
  tabs.splice(index, 1);
  if (!tabs.length) return newTab();
  if (active === tab) active = tabs[Math.min(index, tabs.length - 1)];
  renderAll();
}

function renderTabs() {
  $('#tabs').replaceChildren(
    ...tabs.map((tab) => h('div', {
      class: `tab${tab === active ? ' active' : ''}${isDirty(tab) ? ' dirty' : ''}`,
      onauxclick: (event) => event.button === 1 && closeTab(tab),
    },
      h('button', {
        class: 'open',
        title: tab.draft.name,
        onclick: () => { active = tab; renderAll(); },
      },
        h('span', { class: `method m-${tab.draft.method}` }, tab.draft.method),
        h('span', { class: 'label' }, tab.draft.name)),
      h('button', { class: 'close', 'aria-label': `Close ${tab.draft.name}`, onclick: () => closeTab(tab) },
        h('span', { class: 'dot' }, '●'), h('span', { class: 'x' }, '×')))),
    h('button', { class: 'add', title: `New request (${MOD_KEY}+T)`, 'aria-label': 'New request', onclick: newTab }, '+'));
  $('#tabs .active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------------------------------------------------------------- Editor

/** Called on every draft change; leaves the input being edited alone. */
function draftChanged() {
  renderTabs();
  renderSections();
}

function renderTitle() {
  const found = active.requestId && findRequest(active.requestId);
  $('#breadcrumb').replaceChildren(
    ...(found ? [h('span', { class: 'parent' }, `${found.collection.name} / `)] : []),
    active.draft.name);
  $('#save-as').hidden = !found;
}

function renderRequest() {
  const { draft } = active;
  renderTitle();
  $('#method').value = draft.method;
  $('#method').className = `m-${draft.method}`;
  $('#url').value = draft.url;
  renderSendButton();
  renderSections();
  renderSectionBody();
}

function renderSendButton() {
  $('#send').textContent = active.sendId ? 'Cancel' : 'Send';
}

function renderSections() {
  const { draft } = active;
  const count = (rows) => rows.filter((r) => r.on && r.key).length;
  const sections = [
    ['params', 'Params', count(draft.params)],
    ['headers', 'Headers', count(draft.headers)],
    ['auth', 'Auth', draft.auth.type !== 'none' ? '●' : 0],
    ['body', 'Body', draft.body.type !== 'none' ? '●' : 0],
  ];
  $('#sections').replaceChildren(...sections.map(([id, label, badge]) =>
    h('button', {
      'aria-pressed': String(active.section === id),
      onclick: () => { active.section = id; renderSections(); renderSectionBody(); },
    }, label, badge ? h('span', { class: 'n' }, String(badge)) : null)));
}

function kvTable(rows, keyLabel, onchange) {
  const table = h('div', { class: 'kv' });

  const addRow = (data, isGhost) => {
    // The last row is a placeholder: it is added to the data once typed into.
    const edit = (field) => (event) => {
      data[field] = event.target.value;
      if (isGhost) {
        isGhost = false;
        rows.push(data);
        row.classList.remove('ghost');
        addRow({ on: true, key: '', value: '' }, true);
      }
      onchange();
    };
    const row = h('div', { class: `kv-row${isGhost ? ' ghost' : ''}${data.on ? '' : ' off'}` },
      h('input', {
        type: 'checkbox',
        checked: data.on,
        'aria-label': 'Enabled',
        onchange: (event) => {
          data.on = event.target.checked;
          row.classList.toggle('off', !data.on);
          onchange();
        },
      }),
      h('input', { value: data.key, placeholder: keyLabel, 'aria-label': keyLabel, spellcheck: 'false', oninput: edit('key') }),
      h('input', { value: data.value, placeholder: 'Value', 'aria-label': 'Value', spellcheck: 'false', oninput: edit('value') }),
      h('button', {
        class: 'quiet',
        'aria-label': 'Remove row',
        onclick: () => {
          rows.splice(rows.indexOf(data), 1);
          row.remove();
          onchange();
        },
      }, '×'));
    table.append(row);
  };

  rows.forEach((data) => addRow(data, false));
  addRow({ on: true, key: '', value: '' }, true);
  return table;
}

function renderParams(draft) {
  return [kvTable(draft.params, 'Parameter', () => {
    draft.url = urlWithParams(draft.url, draft.params);
    $('#url').value = draft.url;
    draftChanged();
  })];
}

function renderAuth(draft) {
  const { auth } = draft;
  const field = (label, key, type = 'text') => {
    const id = `auth-${key}`;
    return [
      h('label', { for: id }, label),
      h('input', {
        id, type, value: auth[key], spellcheck: 'false', autocomplete: 'off',
        oninput: (event) => { auth[key] = event.target.value; draftChanged(); },
      }),
    ];
  };
  const select = h('select', {
    id: 'auth-type',
    onchange: () => { auth.type = select.value; draftChanged(); renderSectionBody(); },
  },
    h('option', { value: 'none' }, 'No authentication'),
    h('option', { value: 'bearer' }, 'Bearer token'),
    h('option', { value: 'basic' }, 'Basic (username and password)'));
  select.value = auth.type;
  return [
    h('div', { class: 'fields' },
      h('label', { for: 'auth-type' }, 'Type'), select,
      auth.type === 'bearer' ? field('Token', 'token') : [],
      auth.type === 'basic' ? [field('Username', 'user'), field('Password', 'pass', 'password')].flat() : []),
    auth.type !== 'none' && h('p', { class: 'hint' },
      'Saving the request stores these values as plain text on this computer. A hand-written Authorization header takes precedence.'),
  ].filter(Boolean);
}

function renderBodyEditor(draft) {
  const { body } = draft;
  const select = h('select', {
    'aria-label': 'Body type',
    onchange: () => { body.type = select.value; draftChanged(); renderSectionBody(); },
  },
    h('option', { value: 'none' }, 'No body'),
    h('option', { value: 'json' }, 'JSON'),
    h('option', { value: 'text' }, 'Text'),
    h('option', { value: 'form' }, 'Form (urlencoded)'));
  select.value = body.type;
  const bar = h('div', { class: 'body-bar' }, select);

  if (body.type === 'none') return [bar];
  if (body.type === 'form') return [bar, kvTable(body.form, 'Field', draftChanged)];

  const problem = h('span', { class: 'problem' });
  const check = () => {
    const invalid = body.type === 'json' && body.text.trim() && !formatJson(body.text);
    problem.textContent = invalid ? 'Invalid JSON' : '';
  };
  const editor = h('textarea', {
    'aria-label': 'Body',
    spellcheck: 'false',
    value: body.text,
    oninput: () => { body.text = editor.value; check(); draftChanged(); },
    onkeydown: (event) => {
      if (event.key !== 'Tab' || event.shiftKey) return;
      event.preventDefault();
      document.execCommand('insertText', false, '  '); // keeps undo working
    },
  });
  if (body.type === 'json') {
    bar.append(h('button', {
      onclick: () => {
        const tokens = formatJson(editor.value);
        if (!tokens) return toast('Cannot format: the JSON is invalid.');
        editor.focus();
        editor.select();
        document.execCommand('insertText', false, tokens.map(([text]) => text).join(''));
      },
    }, 'Format'), problem);
  }
  check();
  return [bar, editor];
}

function renderSectionBody() {
  const { draft, section } = active;
  const content = {
    params: () => renderParams(draft),
    headers: () => [kvTable(draft.headers, 'Header', draftChanged)],
    auth: () => renderAuth(draft),
    body: () => renderBodyEditor(draft),
  }[section]();
  $('#section-body').replaceChildren(...content);
}

// ---------------------------------------------------------------- Saving

const nameFromUrl = (url) => url.replace(/^https?:\/\//i, '').replace(/[?#].*$/, '');

/** Saves the tab's request. Returns the saved request, or null if cancelled. */
async function saveRequest(tab) {
  const found = tab.requestId && findRequest(tab.requestId);
  if (!found) return saveAsNew(tab);

  const { request } = found;
  // A different URL usually means a different request: ask before overwriting.
  if (request.url && request.url !== tab.draft.url) {
    const choice = await ask({
      title: 'You changed the URL',
      text: `“${request.name}” is saved with a different URL. Keep it and save this one as new, or replace it.`,
      confirm: 'Save as new',
      other: 'Replace',
    });
    if (!choice) return null;
    if (!choice.other) return saveAsNew(tab);
  }
  Object.assign(request, clone(tab.draft));
  tab.saved = JSON.stringify(tab.draft);
  renderTree();
  renderTabs();
  return (await persist()) ? request : null;
}

/** Creates a request from the tab's content; the tab then edits the new one. */
async function saveAsNew(tab) {
  const original = tab.requestId && findRequest(tab.requestId);
  const select = h('select', { name: 'collection' },
    collections.map((c) => h('option', { value: c.id }, c.name)),
    h('option', { value: '' }, '+ New collection'));
  if (original) select.value = original.collection.id;
  const newName = textField('New collection name', 'collectionName', 'My collection');
  const toggleNew = () => {
    newName.hidden = select.value !== '';
    newName.querySelector('input').disabled = newName.hidden;
  };
  select.addEventListener('change', toggleNew);
  toggleNew();

  // A name derived from the URL follows it; a hand-picked one is kept.
  const isAutoName = tab.draft.name === 'Untitled'
    || (original && tab.draft.name === nameFromUrl(original.request.url));
  const suggested = (isAutoName && nameFromUrl(tab.draft.url)) || tab.draft.name;
  const result = await ask({
    title: original ? 'Save as new' : 'Save request',
    confirm: 'Save',
    fields: [
      textField('Name', 'name', suggested),
      h('label', {}, 'Collection', select),
      newName,
    ],
  });
  if (!result) return null;

  let collection = collections.find((c) => c.id === result.collection);
  if (!collection) {
    collection = { id: uid(), name: result.collectionName.trim(), requests: [] };
    collections.push(collection);
  }
  tab.draft.name = result.name.trim();
  const request = { id: uid(), ...clone(tab.draft), responses: [] };
  collection.requests.push(request);
  openCollections.add(collection.id);
  tab.requestId = request.id;
  tab.savedResponse = null; // it belonged to the original request
  tab.saved = JSON.stringify(tab.draft);
  renderAll();
  return (await persist()) ? request : null;
}

async function saveResponse(tab) {
  const { response } = tab;
  const request = findRequest(tab.requestId)?.request ?? (await saveRequest(tab));
  if (!request) return;
  const when = new Date().toLocaleString(undefined, {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const name = await askName('Save response', `${response.status} ${response.statusText} · ${when}`);
  if (!name) return;
  request.responses.push({ id: uid(), name, savedAt: new Date().toISOString(), response });
  renderTree();
  if (await persist()) toast('Response saved.');
}

// ---------------------------------------------------------------- Send and display

async function sendOrCancel() {
  const tab = active;
  if (tab.sendId) return window.api.cancel(tab.sendId);
  if (!tab.draft.url.trim()) return $('#url').focus();

  const sendId = uid();
  Object.assign(tab, { sendId, error: null, savedResponse: null });
  renderSendButton();
  renderTree();
  renderResponse();

  const result = await window.api.send(sendId, tab.draft);
  tab.sendId = null;
  if (result.ok) tab.response = result.response;
  else if (!result.cancelled) {
    tab.response = null;
    tab.error = result.error;
  }
  if (tab === active) {
    renderSendButton();
    renderResponse();
  }
}

function responseBody(response, raw) {
  if (response.encoding === 'base64') {
    if (/^image\//i.test(response.contentType)) {
      const type = response.contentType.split(';')[0];
      return h('div', { class: 'viewer' }, h('img', { alt: 'Response image', src: `data:${type};base64,${response.body}` }));
    }
    return h('div', { class: 'viewer' }, 'Binary content. Use “Save to file” to open it with another program.');
  }
  if (!response.body) return h('div', { class: 'viewer' }, 'The response has no body.');

  const pre = h('pre', { class: 'viewer', tabindex: '0' });
  const tokens = !raw && response.body.length <= MAX_VISIBLE_CHARS && formatJson(response.body);
  if (tokens) {
    pre.append(...tokens.map(([text, kind]) => (kind ? h('span', { class: `j-${kind}` }, text) : text)));
  } else {
    pre.textContent = response.body.slice(0, MAX_VISIBLE_CHARS);
    if (response.body.length > MAX_VISIBLE_CHARS) {
      pre.append('\n\n… Only the beginning is shown. Use “Save to file” to see all of it.');
    }
  }
  return pre;
}

function renderResponse() {
  const tab = active;
  const response = tab.savedResponse?.response ?? tab.response;
  const show = (...nodes) => $('#response').replaceChildren(...nodes.filter(Boolean));

  if (tab.sendId && !tab.savedResponse) {
    return show(h('div', { class: 'placeholder' }, 'Waiting for the response…'));
  }
  if (!response) {
    return show(tab.error
      ? h('div', { class: 'placeholder error' }, tab.error)
      : h('div', { class: 'placeholder' }, 'Type a URL and press Send to see the response here.'));
  }

  const kind = response.status < 300 ? 'ok' : response.status < 400 ? 'redirect' : 'fail';
  const view = (id, label) => h('button', {
    'aria-pressed': String(tab.view === id),
    onclick: () => { tab.view = id; renderResponse(); },
  }, label);

  const bar = h('div', { class: 'response-bar' },
    h('div', { class: 'switcher' }, view('body', 'Body'), view('headers', `Headers (${response.headers.length})`)),
    h('span', { class: `status ${kind}` }, `${response.status} ${response.statusText}`),
    h('span', { class: 'meta' }, formatTime(response.timeMs)),
    h('span', { class: 'meta' }, formatSize(response.size)),
    response.redirects > 0 && h('span', { class: 'meta', title: response.url },
      response.redirects === 1 ? '1 redirect' : `${response.redirects} redirects`),
    h('span', { class: 'spacer' }),
    h('div', { class: 'actions' },
      tab.view === 'body' && response.encoding === 'utf8' && h('button', {
        class: 'quiet',
        onclick: () => { tab.raw = !tab.raw; renderResponse(); },
      }, tab.raw ? 'Formatted' : 'Raw'),
      response.encoding === 'utf8' && h('button', {
        class: 'quiet',
        onclick: async () => {
          await navigator.clipboard.writeText(response.body);
          toast('Body copied.');
        },
      }, 'Copy'),
      h('button', {
        class: 'quiet',
        onclick: async () => {
          const name = `response.${extensionFor(response.contentType)}`;
          try {
            if (await window.api.saveFile({ name, body: response.body, encoding: response.encoding })) toast('File saved.');
          } catch (err) {
            toast(`Could not write the file: ${err.message}`);
          }
        },
      }, 'Save to file'),
      !tab.savedResponse && h('button', { id: 'save-response', onclick: () => saveResponse(tab) }, 'Save response')));

  const note = tab.savedResponse && h('p', { class: 'saved-note' },
    `Response saved on ${new Date(tab.savedResponse.savedAt).toLocaleString(undefined, { hour12: false })}. Send the request to get a new one.`);

  const content = tab.view === 'body'
    ? responseBody(response, tab.raw)
    : h('div', { class: 'viewer' }, h('table', {}, h('tbody', {},
      response.headers.map(([key, value]) => h('tr', {}, h('td', {}, key), h('td', {}, value))))));
  show(bar, note, content);
}

// ---------------------------------------------------------------- Startup

function renderAll() {
  renderTree();
  renderTabs();
  renderRequest();
  renderResponse();
}

function bindEvents() {
  for (const el of document.querySelectorAll('[title*="Ctrl+"]')) {
    el.title = el.title.replace('Ctrl', MOD_KEY);
  }
  $('#method').append(...METHODS.map((m) => h('option', { value: m }, m)));
  $('#method').addEventListener('change', (event) => {
    active.draft.method = event.target.value;
    event.target.className = `m-${event.target.value}`;
    draftChanged();
  });
  $('#url').addEventListener('input', (event) => {
    active.draft.url = event.target.value;
    active.draft.params = paramsFromUrl(active.draft.url, active.draft.params);
    draftChanged();
    if (active.section === 'params') renderSectionBody();
  });
  $('#url-row').addEventListener('submit', (event) => {
    event.preventDefault();
    sendOrCancel();
  });
  $('#save').addEventListener('click', () => saveRequest(active));
  $('#save-as').addEventListener('click', () => saveAsNew(active));
  $('#new-collection').addEventListener('click', newCollection);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenu();
    const mod = IS_MAC ? event.metaKey : event.ctrlKey;
    if (!mod || event.altKey || $('#modal').open) return;
    const shortcut = event.shiftKey ? { s: () => saveAsNew(active) }[event.key.toLowerCase()] : {
      enter: () => { if (!active.sendId) sendOrCancel(); },
      s: () => saveRequest(active),
      t: newTab,
      w: () => closeTab(active),
    }[event.key.toLowerCase()];
    if (!shortcut) return;
    event.preventDefault();
    shortcut();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('#menu')) closeMenu();
  });

  const splitter = $('#splitter');
  splitter.addEventListener('pointerdown', (event) => splitter.setPointerCapture(event.pointerId));
  splitter.addEventListener('pointermove', (event) => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    const top = $('#request').getBoundingClientRect().top;
    const height = Math.min(Math.max(event.clientY - top, 150), innerHeight - top - 115);
    $('main').style.setProperty('--split', `${height}px`);
  });

  window.addEventListener('beforeunload', (event) => {
    if (tabs.some(isDirty)) event.preventDefault();
  });
}

bindEvents();
let loaded;
try {
  loaded = await window.api.load();
} catch (err) {
  loadFailed = true;
  loaded = { collections: [], warning: `Could not load your collections: ${err.message}` };
}
collections = loaded.collections;
collections.forEach((c) => openCollections.add(c.id));
newTab();
if (loaded.warning) toast(loaded.warning);
