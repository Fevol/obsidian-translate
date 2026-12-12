const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
require('./block-network.cjs');
const { JSDOM } = require('jsdom');

class Modal {
  constructor(app, modalEl) { this.app = app; this.modalEl = modalEl; }
  open() { this.modalEl.ownerDocument.body.append(this.modalEl); }
  close() { this.modalEl.remove(); }
}

const notices = [];
const obsidian = { Modal, Notice: class { constructor(text) { notices.push(text); } } };
const root = path.resolve(__dirname, '../..');
const bundle = esbuild.buildSync({
  stdin: {
    resolveDir: root,
    contents: `
      export * from './src/plugin-locales/dictionaries.ts';
      export * from './src/plugin-locales/integration.ts';
      export * from './src/plugin-locales/localized-dom.ts';
    `,
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  external: ['obsidian'],
  write: false,
  minify: true,
});
const fixture = new Module(path.join(root, 'tests/offline/__plugin_locales_fixture__.cjs'));
fixture.require = name => { assert.equal(name, 'obsidian'); return obsidian; };
fixture._compile(bundle.outputFiles[0].text, fixture.id);
const { LOCALE_DIRECTORY, LocalizedDom, parseDictionary, readDictionaries, registerPluginLocales } = fixture.exports;
const settle = () => new Promise(resolve => setImmediate(resolve));
const dictionaryPath = `.custom-config/${LOCALE_DIRECTORY}`;
const file = id => `${dictionaryPath}/${id}.json`;
const encode = (id, entries) => JSON.stringify({ schema: 1, locale: 'ja', pluginId: id, ...entries });

function vault(files) {
  return {
    configDir: '.custom-config',
    adapter: {
      exists: async name => name === dictionaryPath,
      list: async () => ({ files: [...files.keys()] }),
      stat: async name => ({ type: 'file', size: Buffer.byteLength(files.get(name)) }),
      read: async name => files.get(name),
    },
  };
}

function element(t, html) {
  const dom = new JSDOM(`<body>${html}</body>`);
  t.after(() => dom.window.close());
  return dom.window.document.body.firstElementChild;
}

test('validates dictionary identity, exact labels, custom config folder and isolated broken files', async () => {
  const data = new Map([
    [file('calendar'), '\uFEFF' + encode('calendar', { text: { 'Text  with whitespace': '日本語' } })],
    [file('different'), encode('calendar', {})],
    [file('disabled'), encode('disabled', { enabled: false })],
    [file('large'), ' '.repeat(512 * 1024 + 1)],
    [`${dictionaryPath}/../private.json`, 'never read'],
    [`${dictionaryPath}/nested/other.json`, 'never read'],
  ]);
  const actual = await readDictionaries(vault(data));
  assert.deepEqual([...actual.dictionaries.keys()], ['calendar']);
  assert.equal(actual.dictionaries.get('calendar').text.get('Text with whitespace'), '日本語');
  assert.equal(actual.errors, 2);
  assert.throws(() => parseDictionary(encode('calendar', { text: { Wrong: 7 } }), 'calendar'));
});

test('changes only labels and preserves links, input values, option values, node identity and events', async t => {
  const container = element(t, `<div><button title="Open"> Open </button><a href="https://example.invalid/">Open</a>
    <select><option value="keep">Open</option><option>Open</option></select><input placeholder="Open" value="Open">
    <div contenteditable="true">Open</div><code>Open</code><div class="nav-file">Open</div></div>`);
  const button = container.querySelector('button');
  const link = container.querySelector('a');
  const input = container.querySelector('input');
  const option = container.querySelector('option');
  let clicks = 0;
  button.addEventListener('click', () => clicks++);
  const localizer = new LocalizedDom(container, text => text === 'Open' ? '<b>開く</b>' : undefined);
  assert.equal(container.querySelector('b'), null);
  assert.equal(container.querySelector('button'), button);
  assert.equal(button.textContent, ' <b>開く</b> ');
  assert.equal(button.title, '<b>開く</b>');
  assert.equal(link.getAttribute('href'), 'https://example.invalid/');
  assert.equal(input.value, 'Open');
  assert.equal(input.placeholder, '<b>開く</b>');
  assert.equal(option.value, 'keep');
  assert.equal(option.textContent, '<b>開く</b>');
  assert.equal(option.nextElementSibling.value, 'Open');
  assert.equal(container.querySelector('[contenteditable]').textContent, 'Open');
  assert.equal(container.querySelector('.nav-file').textContent, 'Open');
  assert.equal(container.querySelector('code').textContent, 'Open');
  button.click();
  assert.equal(clicks, 1);
  localizer.dispose();
  assert.equal(button.textContent, ' Open ');
  assert.equal(input.placeholder, 'Open');
});

test('reapplies translations on redraw and leaves newly changed labels intact on unload', async t => {
  const container = element(t, '<main><button>Open</button></main>');
  const first = container.firstElementChild;
  const localizer = new LocalizedDom(container, text => text === 'Open' ? '開く' : undefined);
  assert.equal(first.textContent, '開く');
  const second = first.cloneNode();
  second.textContent = 'Open';
  first.replaceWith(second);
  await settle();
  assert.equal(first.textContent, 'Open');
  assert.equal(second.textContent, '開く');
  second.firstChild.data = 'Open in a new pane';
  localizer.dispose();
  assert.equal(second.textContent, 'Open in a new pane');
});

function appFixture(t, files) {
  const ref = element(t, '<main></main>');
  const events = new Map();
  const commands = new Map();
  const leaves = [];
  const app = {
    vault: vault(files),
    workspace: {
      onLayoutReady: fn => fn(),
      on: (name, fn) => (events.set(name, fn), name),
      offref: name => events.delete(name),
      iterateAllLeaves: callback => leaves.forEach(callback),
    },
    commands: {
      addCommand: command => commands.set(command.id, command),
      removeCommand: id => commands.delete(id),
      listCommands: () => [...commands.values()],
      findCommand: id => commands.get(id),
    },
    setting: {
      activeTab: null,
      pluginTabs: [],
      page: null,
      open() {}, close() { this.activeTab = null; },
      openTab(tab) { this.activeTab = tab; this.page = null; },
      openPage(page) { this.page = page; },
      closePage() { this.page = null; },
      getCurrentPageEl() { return this.page ?? this.activeTab.containerEl; },
    },
  };
  let unload;
  let reload;
  const plugin = { app, register: fn => { unload = fn; }, addCommand: cmd => { reload = cmd.callback; } };
  return { app, ref, events, leaves, commands, start: () => registerPluginLocales(plugin), reload: () => reload(), unload: () => unload() };
}

test('scopes settings to the owning plugin and installed descriptions to the matching manifest id', async t => {
  const source = 'Calendar view of your daily notes';
  const data = new Map([[file('calendar'), encode('calendar', { text: { Open: '開く' }, description: { source, ja: '日次ノート' } })]]);
  const fixture = appFixture(t, data);
  const tab = { id: 'calendar', containerEl: element(t, '<main><button>Open</button></main>') };
  const child = element(t, '<div><button>Open</button></div>');
  const builtIn = { id: 'general', containerEl: element(t, '<main>Open</main>') };
  const installed = {
    id: 'community-plugins',
    containerEl: element(t, `<main><div class="setting-item" data-plugin-id="calendar"><p class="setting-item-description">${source}</p></div>
      <div class="setting-item" data-plugin-id="similar"><p class="setting-item-description">${source}</p></div></main>`),
  };
  fixture.app.setting.pluginTabs.push(tab);
  fixture.start();
  await settle();
  fixture.app.setting.openTab(tab);
  assert.equal(tab.containerEl.textContent, '開く');
  fixture.app.setting.openPage(child);
  assert.equal(tab.containerEl.textContent, 'Open');
  assert.equal(child.textContent, '開く');
  fixture.app.setting.closePage();
  assert.equal(child.textContent, 'Open');
  fixture.app.setting.openTab(builtIn);
  assert.equal(builtIn.containerEl.textContent, 'Open');
  fixture.app.setting.openTab(installed);
  assert.deepEqual([...installed.containerEl.querySelectorAll('p')].map(e => e.textContent), ['日次ノート', source]);
  fixture.unload();
  assert.equal(installed.containerEl.querySelector('p').textContent, source);
  assert.equal(fixture.events.size, 0);
});

test('reuses a pack after plugin update and checks the new labels before localizing', async t => {
  const cmd = { source: 'Calendar: Open', ja: 'Calendar: 開く' };
  const files = new Map([[file('calendar'), encode('calendar', { testedVersion: '1.0', commands: { open: cmd } })]]);
  const fixture = appFixture(t, files);
  const original = { id: 'calendar:open', name: cmd.source, callback: () => 'unchanged' };
  fixture.app.commands.addCommand(original);
  fixture.start();
  await settle();
  assert.equal(original.name, cmd.ja);
  fixture.app.commands.removeCommand(original.id);
  const updated = { ...original, name: cmd.source };
  fixture.app.commands.addCommand(updated);
  assert.equal(updated.name, cmd.ja);
  assert.equal(updated.callback(), 'unchanged');
  fixture.app.commands.removeCommand(updated.id);
  const changed = { ...original, name: 'Calendar: Open folder' };
  fixture.app.commands.addCommand(changed);
  assert.equal(changed.name, 'Calendar: Open folder');
  files.set(file('calendar'), encode('calendar', { commands: { open: { source: changed.name, ja: 'Calendar: フォルダーを開く' } } }));
  fixture.reload();
  await settle();
  assert.equal(changed.name, 'Calendar: フォルダーを開く');
  fixture.unload();
  assert.equal(changed.name, 'Calendar: Open folder');
});

test('localizes known views and modals in their own documents and preserves other vaults', async t => {
  const data = new Map([
    [file('calendar'), encode('calendar', { text: { Today: '今日' } })],
    [file('omnisearch'), encode('omnisearch', { text: { 'Search notes': 'ノートを検索' } })],
  ]);
  const fixture = appFixture(t, data);
  const view = element(t, '<div><button>Today</button></div>');
  const modal = element(t, '<div class="omnisearch-modal"><input placeholder="Search notes"><div class="omnisearch-result">Search notes</div></div>');
  const foreign = element(t, '<div class="omnisearch-modal"><input placeholder="Search notes"></div>');
  fixture.start();
  await settle();
  fixture.leaves.push({ view: { getViewType: () => 'calendar', containerEl: view } });
  fixture.events.get('layout-change')();
  const ownModal = new Modal(fixture.app, modal);
  ownModal.open();
  new Modal({}, foreign).open();
  assert.equal(view.textContent, '今日');
  assert.equal(modal.querySelector('input').placeholder, 'ノートを検索');
  assert.equal(modal.querySelector('.omnisearch-result').textContent, 'Search notes');
  assert.equal(foreign.querySelector('input').placeholder, 'Search notes');
  ownModal.close();
  assert.equal(modal.querySelector('input').placeholder, 'Search notes');
  data.clear();
  fixture.reload();
  await settle();
  assert.equal(view.textContent, 'Today');
  assert.equal(fixture.events.size, 0);
  fixture.unload();
});

test('uses the Tag Wrangler event and known section to localize only the menu labels', async t => {
  const data = new Map([[file('tag-wrangler'), encode('tag-wrangler', { menu: {
    'tag-rename': { 'Rename {tag}': '{tag} の名前を変更' },
    'tag-hierarchy': { 'Collapse tags at this level': '同じ階層を折りたたむ' },
  } })]]);
  const fixture = appFixture(t, data);
  const makeItem = (source, section) => {
    const titleEl = fixture.ref.ownerDocument.createElement('span');
    titleEl.textContent = source;
    return { titleEl, section, setTitle(text) { this.titleEl.textContent = text; } };
  };
  fixture.start();
  await settle();
  const rename = makeItem('Rename #topic/path', 'tag-rename');
  const other = makeItem('Rename #topic/path', 'other');
  const hierarchy = makeItem('Collapse tags at this level', 'tag-hierarchy');
  const menu = { items: [rename, other], showAtPosition() { return this.items.map(item => item.titleEl.textContent); } };
  fixture.events.get('tag-wrangler:contextmenu')(menu, 'topic/path');
  menu.items.push(hierarchy);
  assert.deepEqual(menu.showAtPosition(), ['#topic/path の名前を変更', 'Rename #topic/path', '同じ階層を折りたたむ']);
  fixture.unload();
});
