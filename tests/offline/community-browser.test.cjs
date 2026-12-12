const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
require('./block-network.cjs');
const { JSDOM } = require('jsdom');

class Modal {
  constructor(app, element, host) {
    this.app = app;
    this.modalEl = element;
    this.host = host;
  }
  open() { this.host.append(this.modalEl); }
  close() { this.modalEl.remove(); }
}

let request;
const obsidian = {
  Modal, moment: { locale: () => 'en' }, Platform: { isDesktop: true },
  requestUrl: (...args) => {
    assert.ok(request, 'Obsidian requests must be stubbed');
    return request(...args);
  },
};
const root = path.resolve(__dirname, '../..');
const compiled = esbuild.buildSync({
  stdin: {
    resolveDir: root,
    contents: `
      export * from './src/community-browser/translation.ts';
      export * from './src/community-browser/limits.ts';
      export * from './src/community-browser/integration.ts';
      export { settings } from './src/stores.ts';
      export { DummyTranslate } from './src/handlers/dummy-translate.ts';
      export { FanyiQq } from './src/handlers/fanyi-qq.ts';
      export { YandexTranslate } from './src/handlers/yandex-translate.ts';
    `,
  },
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['obsidian'],
  write: false,
  minify: true,
});
const fixture = new Module(path.join(root, 'tests/offline/__catalog_fixture__.cjs'));
fixture.require = name => {
  if (name === 'util') return require('node:util');
  assert.equal(name, 'obsidian');
  return obsidian;
};
fixture._compile(compiled.outputFiles[0].text, fixture.filename ?? fixture.id);
const {
  CommunityBrowserTranslation, registerCommunityBrowserTranslation, TranslationCache,
  MAX_REQUESTS, MAX_SENT_CHARACTERS, MAX_CACHE_ENTRIES, MAX_CACHE_CHARACTERS, splitDescription,
  settings, DummyTranslate, FanyiQq, YandexTranslate,
} = fixture.exports;

const toolbar = '[data-translate-community="controls"]';
const translation = '[data-translate-community="translation"]';
const settle = () => new Promise(resolve => setImmediate(resolve));
const translated = (text = '日本語訳') => ({ status_code: 200, translation: text });

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function mockService(implementation = async () => translated()) {
  const calls = [];
  return {
    id: 'mock-service', valid: true, available_languages: ['en', 'ja'], byte_limit: Infinity, calls,
    translate: (...args) => {
      calls.push(args);
      return implementation(...args);
    },
  };
}

function browser(t, { descriptions = ['Visible description', 'Another description'], readme = '', popup = false } = {}) {
  const host = new JSDOM('<!doctype html><body></body>', { url: 'https://obsidian.invalid/' });
  t.after(() => host.window.close());
  const doc = host.window.document;
  const element = doc.createElement('div');
  element.className = 'modal mod-community-modal mod-community-plugin';
  element.innerHTML = `
    <div class="community-modal-controls"><div class="community-modal-search"><input></div></div>
    <div class="community-modal-search-results-wrapper"><div class="community-modal-search-results"></div></div>
    <div class="community-modal-details">${readme ? `<div class="community-modal-info">
      <div class="community-modal-info-desc">Short description</div>
      <button type="button">Install</button><div class="community-modal-readme">${readme}</div>
    </div>` : ''}</div>`;
  const wrapper = element.querySelector('.community-modal-search-results-wrapper');
  const list = wrapper.firstElementChild;
  wrapper.getBoundingClientRect = () => ({ left: 0, right: 300, top: 20, bottom: 200 });
  const cards = descriptions.map(text => {
    const card = doc.createElement('div');
    card.className = 'community-item';
    const description = doc.createElement('div');
    description.className = 'community-item-desc';
    description.textContent = text;
    card.append(description);
    card.getBoundingClientRect = () => ({ left: 0, right: 300, top: 40, bottom: 65 });
    list.append(card);
    return card;
  });
  if (popup) doc.body.classList.add('is-popout-modal');
  doc.body.append(element);
  return { win: host.window, doc, element, list, wrapper, cards };
}

function controls(element) {
  const buttons = Array.from(element.querySelectorAll(`${toolbar} button`));
  assert.equal(buttons.length, 5);
  return { list: buttons[0], detail: buttons[1], toggle: buttons[2], cancel: buttons[3], clear: buttons[4] };
}

function status(element) {
  return element.querySelector(`${toolbar} [role=status]`)?.textContent;
}

test('catalog opening, search, redraw and scrolling are idle, then only viewport cards are sent', async t => {
  const service = mockService();
  const feature = new CommunityBrowserTranslation(() => service);
  const view = browser(t, { descriptions: ['Fully visible', 'Partially visible', 'Below the viewport', 'Hidden'] });
  t.after(() => feature.dispose());
  view.cards[1].getBoundingClientRect = () => ({ left: 0, right: 300, top: 195, bottom: 230 });
  view.cards[2].getBoundingClientRect = () => ({ left: 0, right: 300, top: 201, bottom: 245 });
  view.cards[3].hidden = true;
  feature.mount(view.element);
  const input = view.element.querySelector('input');
  input.value = 'search text';
  input.dispatchEvent(new view.win.Event('input', { bubbles: true }));
  view.wrapper.dispatchEvent(new view.win.Event('scroll'));
  view.cards[0].querySelector('.community-item-desc').textContent = 'Redrawn description';
  await settle();
  assert.equal(service.calls.length, 0);
  controls(view.element).list.click();
  await settle();
  assert.deepEqual(service.calls.map(args => args.slice(0, 3)), [
    ['Redrawn description', 'en', 'ja'], ['Partially visible', 'en', 'ja'],
  ]);
  assert.ok(service.calls.every(args => args[3].single_request && !args[3].apply_glossary));
  assert.equal(view.cards[2].querySelector(translation), null);
  assert.equal(view.cards[3].querySelector(translation), null);
});

test('README uses unique text blocks and plain-text output, and preserves the original HTML and events', async t => {
  const service = mockService(async () => translated('<img src=x onerror="unexpected()">訳文'));
  const feature = new CommunityBrowserTranslation(() => service);
  const view = browser(t, { readme: `
    <h2>Heading</h2><p>Paragraph with <a href="https://example.invalid/guide">a link</a></p>
    <ul><li>Outer item<ul><li>Nested item</li></ul></li></ul>
    <table><caption>Caption</caption><tr><th>Header</th><td><p>Cell paragraph</p></td></tr></table>
    <div>Loose text with <code>EXCLUDED_INLINE</code></div><pre><code>EXCLUDED_CODE</code></pre>
    <form><p>EXCLUDED_FORM</p><input value="EXCLUDED_INPUT"></form>
    <div contenteditable><p>EXCLUDED_EDIT</p></div><div class="internal-embed"><p>EXCLUDED_EMBED</p></div>
    <script type="text/plain">EXCLUDED_SCRIPT</script><style>EXCLUDED_STYLE</style><img alt="EXCLUDED_IMAGE">
  ` });
  t.after(() => feature.dispose());
  const link = view.element.querySelector('a');
  const code = view.element.querySelector('pre');
  const install = view.element.querySelector('.community-modal-info button');
  let events = 0;
  link.addEventListener('click', event => { event.preventDefault(); events++; });
  install.addEventListener('click', () => events++);
  feature.mount(view.element);
  const buttons = controls(view.element);
  buttons.detail.click();
  await settle();
  assert.deepEqual(service.calls.map(args => args[0]), [
    'Short description', 'Heading', 'Paragraph with a link', 'Outer item', 'Nested item',
    'Caption', 'Header', 'Cell paragraph', 'Loose text with',
  ]);
  const outputs = Array.from(view.element.querySelectorAll(translation));
  assert.equal(outputs.length, 9);
  assert.ok(outputs.every(el => el.textContent.startsWith('<img') && el.children.length === 0));
  assert.equal(view.element.querySelector('a'), link);
  assert.equal(link.getAttribute('href'), 'https://example.invalid/guide');
  assert.equal(view.element.querySelector('pre'), code);
  assert.equal(code.textContent, 'EXCLUDED_CODE');
  link.click();
  install.click();
  assert.equal(events, 2);
  buttons.toggle.click();
  assert.ok(outputs.every(el => el.hidden));
  assert.equal(buttons.toggle.textContent, '訳文を表示');
  buttons.toggle.click();
  assert.ok(outputs.every(el => !el.hidden));
  buttons.detail.click();
  await settle();
  assert.equal(service.calls.length, 9);
});

test('a second manual operation resumes after the 20-request limit', async t => {
  const service = mockService();
  const feature = new CommunityBrowserTranslation(() => service);
  const view = browser(t, { descriptions: Array.from({ length: 25 }, (_, i) => `Plugin description ${i}`) });
  t.after(() => feature.dispose());
  feature.mount(view.element);
  const buttons = controls(view.element);
  buttons.list.click();
  await settle();
  assert.equal(service.calls.length, MAX_REQUESTS);
  assert.equal(view.element.querySelectorAll(translation).length, MAX_REQUESTS);
  assert.match(status(view.element), /未完了/);
  buttons.list.click();
  await settle();
  assert.equal(service.calls.length, 25);
  assert.equal(new Set(service.calls.map(args => args[0])).size, 25);
  assert.equal(view.element.querySelectorAll(translation).length, 25);
});

test('a long block resumes after the character budget with every word represented', async t => {
  const service = mockService();
  const feature = new CommunityBrowserTranslation(() => service);
  const text = Array.from({ length: 2_400 }, (_, i) => `word${i}`).join(' ');
  const view = browser(t, { descriptions: [text] });
  t.after(() => feature.dispose());
  feature.mount(view.element);
  const buttons = controls(view.element);
  buttons.list.click();
  await settle();
  const initial = service.calls.slice();
  assert.ok(initial.reduce((sum, [part]) => sum + part.length, 0) <= MAX_SENT_CHARACTERS);
  assert.match(status(view.element), /未完了/);
  buttons.list.click();
  await settle();
  assert.ok(service.calls.slice(initial.length).reduce((sum, [part]) => sum + part.length, 0) <= MAX_SENT_CHARACTERS);
  assert.equal(service.calls.map(([part]) => part).join(' '), text);
});

test('input limits use UTF-8 bytes and keep Unicode code points together', () => {
  const source = 'ab🙂é漢z';
  const parts = Array.from(splitDescription(source, 5));
  assert.equal(parts.join(''), source);
  assert.ok(parts.every(part => Buffer.byteLength(part) <= 5));
  assert.throws(() => Array.from(splitDescription('🙂', 3)), /too small/);
});

test('cache limits entries and characters and rejects empty translations', () => {
  const cache = new TranslationCache();
  cache.set('empty', ' ');
  assert.equal(cache.get('empty'), undefined);
  for (let i = 0; i < MAX_CACHE_ENTRIES; i++) cache.set(String(i), '訳');
  assert.equal(cache.get('0'), '訳');
  cache.set('additional', '訳');
  assert.equal(cache.get('1'), undefined);
  assert.equal(cache.get('0'), '訳');
  cache.clear();
  cache.set('large', 'a'.repeat(MAX_CACHE_CHARACTERS - 5));
  cache.set('next', 'b');
  assert.equal(cache.get('large'), undefined);
  cache.set('oversize', 'a'.repeat(MAX_CACHE_CHARACTERS));
  assert.equal(cache.get('oversize'), undefined);
});

test('cancel holds the shared lock until the in-flight call settles and discards its result', async t => {
  const pending = deferred();
  let first = true;
  const service = mockService(() => {
    if (first) { first = false; return pending.promise; }
    return Promise.resolve(translated());
  });
  const feature = new CommunityBrowserTranslation(() => service);
  const one = browser(t);
  const two = browser(t, { popup: true });
  t.after(() => feature.dispose());
  feature.mount(one.element);
  feature.mount(two.element);
  const main = controls(one.element);
  const popup = controls(two.element);
  main.list.click();
  main.list.click();
  popup.list.click();
  assert.equal(service.calls.length, 1);
  main.cancel.click();
  assert.equal(service.calls[0][3].signal.aborted, true);
  popup.list.click();
  assert.equal(service.calls.length, 1);
  pending.resolve(translated('discarded'));
  await settle();
  assert.equal(one.element.querySelector(translation), null);
  assert.equal(service.calls.length, 1);
  popup.list.click();
  await settle();
  assert.equal(service.calls.length, 3);
  assert.equal(two.element.querySelector(translation).ownerDocument, two.doc);
  assert.equal(two.element.querySelector(translation).textContent, '日本語訳');
});

for (const change of ['search', 'plugin', 'detail-replaced', 'settings', 'closed', 'unmounted', 'disabled']) {
  test(`late results and subsequent sends are discarded after ${change}`, async t => {
    const pending = deferred();
    const service = mockService(() => pending.promise);
    const feature = new CommunityBrowserTranslation(() => service);
    const view = browser(t, { popup: true, readme: '<p>First paragraph</p><p>Second paragraph</p>' });
    t.after(() => feature.dispose());
    feature.mount(view.element);
    controls(view.element).detail.click();
    assert.equal(service.calls.length, 1);
    if (change === 'search') {
      const input = view.element.querySelector('input');
      input.value = 'a different search';
      input.dispatchEvent(new view.win.Event('input', { bubbles: true }));
    } else if (change === 'plugin') {
      view.cards[0].click();
      view.cards[0].classList.add('is-selected');
    } else if (change === 'detail-replaced') {
      const detail = view.element.querySelector('.community-modal-info');
      detail.replaceWith(detail.cloneNode(true));
    } else if (change === 'settings') {
      feature.invalidate('設定変更');
    } else if (change === 'closed') {
      view.win.dispatchEvent(new view.win.Event('pagehide'));
    } else if (change === 'disabled') {
      feature.dispose();
    } else {
      view.element.remove();
    }
    pending.resolve(translated('late output'));
    await settle();
    assert.equal(service.calls.length, 1);
    assert.equal(view.element.querySelector(translation), null);
    if (['closed', 'unmounted', 'disabled'].includes(change)) assert.equal(view.element.querySelector(toolbar), null);
  });
}

for (const response of [{ status_code: 429 }, translated('  '), new Error('transport details')]) {
  test('a failed or empty response stops the run without retries', async t => {
    const service = mockService(async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    const feature = new CommunityBrowserTranslation(() => service);
    const view = browser(t);
    t.after(() => feature.dispose());
    feature.mount(view.element);
    controls(view.element).list.click();
    await settle();
    assert.equal(service.calls.length, 1);
    assert.equal(view.element.querySelector(translation), null);
    assert.match(status(view.element), /停止/);
    assert.doesNotMatch(status(view.element), /transport details/);
  });
}

test('clearing and settings changes invalidate results shared between catalogs', async t => {
  const service = mockService();
  const feature = new CommunityBrowserTranslation(() => service);
  const view = browser(t, { descriptions: ['A description'] });
  const other = browser(t, { descriptions: ['A description'], popup: true });
  t.after(() => feature.dispose());
  feature.mount(view.element);
  feature.mount(other.element);
  controls(view.element).list.click();
  await settle();
  controls(other.element).list.click();
  await settle();
  assert.equal(service.calls.length, 1);
  controls(other.element).clear.click();
  assert.equal(view.element.querySelector(translation), null);
  assert.equal(other.element.querySelector(translation), null);
  controls(view.element).list.click();
  await settle();
  assert.equal(service.calls.length, 2);
  feature.invalidate('サービス変更');
  controls(view.element).list.click();
  await settle();
  assert.equal(service.calls.length, 3);
});

test('the modal integration scopes to its own vault, supports separate documents and cleans up on disable', async t => {
  const service = mockService();
  const view = browser(t);
  const popup = browser(t, { popup: true });
  const theme = browser(t);
  theme.element.classList.replace('mod-community-plugin', 'mod-community-theme');
  const foreign = browser(t);
  const dispose = [];
  const app = { workspace: { containerEl: view.doc.body } };
  const plugin = { app, translator: service, register: fn => dispose.push(fn) };
  const config = { community_browser_translation: true, translation_service: service.id };
  settings.set(config);
  registerCommunityBrowserTranslation(plugin);
  t.after(() => dispose.forEach(fn => fn()));
  const catalog = new Modal(app, view.element, view.doc.body);
  const separate = new Modal(app, popup.element, popup.doc.body);
  catalog.open();
  separate.open();
  new Modal(app, theme.element, theme.doc.body).open();
  new Modal({}, foreign.element, foreign.doc.body).open();
  assert.equal(theme.element.querySelector(toolbar), null);
  assert.equal(foreign.element.querySelector(toolbar), null);
  const button = controls(popup.element).list;
  button.click();
  await settle();
  assert.equal(service.calls.length, 2);
  assert.equal(popup.element.querySelector(translation).ownerDocument, popup.doc);
  settings.set({ ...config, community_browser_translation: false });
  assert.equal(view.element.querySelector(toolbar), null);
  assert.equal(popup.element.querySelector(translation), null);
  button.click();
  assert.equal(service.calls.length, 2);
  settings.set(config);
  assert.ok(popup.element.querySelector(toolbar));
  separate.close();
  assert.equal(popup.element.querySelector(toolbar), null);
});

test('the normal translation entry point cannot split a catalog request or run a detector', async () => {
  const service = new DummyTranslate();
  service.available_languages = ['en', 'ja'];
  service.byte_limit = 7;
  const sent = [];
  service.service_translate = async (...args) => { sent.push(args); return translated(); };
  service.detect = async () => assert.fail('the catalog does not detect languages');
  service.validate = async () => assert.fail('the catalog does not validate credentials');
  assert.equal((await service.translate('abcdefg', 'en', 'ja', { single_request: true })).status_code, 200);
  assert.equal((await service.translate('abcdefgh', 'en', 'ja', { single_request: true })).status_code, 413);
  assert.equal(sent.length, 1);
});

test('Tencent stays within one HTTP request and honours cancellation before signing completes', async t => {
  const service = new FanyiQq({ api_key: '', app_id: '', region: 'offline' });
  service.available_languages = ['en', 'ja'];
  service.sign_message = async () => ({ authorization: 'offline', timestamp: '0' });
  const sends = [];
  request = async params => {
    sends.push(params);
    return { status: 200, json: { Response: { Error: { Code: 'UnsupportedOperation.UnsupportedSourceLanguage' } } } };
  };
  t.after(() => { request = undefined; });
  const result = await service.translate('English', 'en', 'ja', { single_request: true });
  assert.equal(result.status_code, 400);
  assert.equal(sends.length, 1);
  const signing = deferred();
  const abort = new AbortController();
  service.sign_message = () => signing.promise;
  const pending = service.translate('English', 'en', 'ja', { single_request: true, signal: abort.signal });
  abort.abort();
  signing.resolve({ authorization: 'offline', timestamp: '0' });
  assert.equal((await pending).status_code, 499);
  assert.equal(sends.length, 1);
  assert.equal(service.failure_count, 1);
});

test('Yandex explicitly sends the source language for the catalog operation', async t => {
  const service = new YandexTranslate({ api_key: '' });
  service.available_languages = ['en', 'ja'];
  let payload;
  request = async params => {
    payload = JSON.parse(params.body);
    return { status: 200, json: { translations: [{ text: '訳文' }] } };
  };
  t.after(() => { request = undefined; });
  assert.equal((await service.translate('English', 'en', 'ja', { single_request: true })).status_code, 200);
  assert.deepEqual(payload, { texts: ['English'], sourceLanguageCode: 'en', targetLanguageCode: 'ja' });
});
