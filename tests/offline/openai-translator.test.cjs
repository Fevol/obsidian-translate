/*
 * Deterministic tests for the personal OpenAI adapter. No real credentials are
 * read, and no network requests are permitted. The upstream integration tests
 * deliberately are not imported: their Obsidian mock forwards to real fetch.
 */
const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');
const esbuild = require('esbuild');

function denyNetwork() {
  throw new Error('Network access is forbidden in the offline test suite');
}

globalThis.fetch = denyNetwork;
globalThis.WebSocket = class ForbiddenWebSocket { constructor() { denyNetwork(); } };
for (const [name, methods] of [
  ['node:http', ['request', 'get']],
  ['node:https', ['request', 'get']],
  ['node:net', ['connect', 'createConnection']],
  ['node:tls', ['connect']],
]) {
  const api = require(name);
  for (const method of methods) api[method] = denyNetwork;
}

const requests = [];
let respond;
const obsidianStub = {
  moment: { locale: () => 'en' },
  Platform: { isSafari: false, isMacOS: false, isDesktop: true },
  requestUrl: async (request) => {
    requests.push(request);
    return respond(request);
  },
};

const root = path.resolve(__dirname, '../..');
const built = esbuild.buildSync({
  entryPoints: [path.join(root, 'src/handlers/openai-translator.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['obsidian'],
  write: false,
  logLevel: 'silent',
});
const fixture = new Module(path.join(root, 'tests/offline/__adapter_fixture__.cjs'));
fixture.filename = path.join(root, 'tests/offline/__adapter_fixture__.cjs');
fixture.paths = Module._nodeModulePaths(root);
fixture.require = (name) => {
  if (name === 'obsidian') return obsidianStub;
  throw new Error(`Unexpected external module in offline adapter fixture: ${name}`);
};
fixture._compile(built.outputFiles[0].text, fixture.filename);
const { OpenaiTranslator } = fixture.exports;

const FAKE_KEY = 'offline-test-key-not-a-real-credential';
const LUNA = 'gpt-6-luna';
function translator(overrides = {}) {
  const result = new OpenaiTranslator({
    host: 'api.openai.com', api_key: FAKE_KEY, model: LUNA, ...overrides,
  });
  result.available_languages = ['en', 'ja', 'fr'];
  return result;
}

function response(content = '翻訳結果', changes = {}) {
  return {
    status: 200,
    json: {
      choices: [{ finish_reason: 'stop', message: { content, refusal: null } }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      model: LUNA,
      service_tier: 'default',
    },
    ...changes,
  };
}

const routes = [
  ['validate', (service) => service.service_validate(), 32],
  ['detect', (service) => service.service_detect('English sample'), 64],
  ['translate', (service) => service.service_translate('English sample', 'en', 'ja'), 4096],
];

function assertFailure(result) {
  assert.notEqual(result.status_code, 200);
  assert.equal(result.translation, undefined);
  assert.equal(result.detected_languages, undefined);
  assert.notEqual(result.valid, true);
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.length > 0);
}

beforeEach(() => {
  requests.length = 0;
  respond = () => response();
});

test('network entry points are blocked independently of requestUrl', () => {
  assert.throws(() => globalThis.fetch('https://api.openai.com'), /forbidden/);
  assert.throws(() => require('node:https').request('https://api.openai.com'), /forbidden/);
  assert.throws(() => new globalThis.WebSocket('wss://api.openai.com'), /forbidden/);
  assert.equal(requests.length, 0);
});

test('a missing model defaults to Luna', () => {
  assert.equal(translator({ model: undefined }).model, LUNA);
});

test('partial settings updates preserve a selected model and existing credentials', async () => {
  const service = translator();
  service.update_settings({ host: 'https://api.openai.com' });
  assert.equal(service.model, LUNA);
  await service.service_translate('Sample', 'en', 'ja');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.Authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(JSON.parse(requests[0].body).model, LUNA);
});

test('partial key update retains model and endpoint', async () => {
  const service = translator();
  service.update_settings({ api_key: 'another-offline-test-key' });
  await service.service_translate('Sample', 'en', 'ja');
  assert.equal(requests[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(requests[0].headers.Authorization, 'Bearer another-offline-test-key');
  assert.equal(JSON.parse(requests[0].body).model, LUNA);
});

for (const [name, call, tokenLimit] of routes) {
  test(`${name} uses one standard, non-reasoning Luna request with an output cap`, async () => {
    respond = () => response(name === 'detect' ? 'en' : 'OK');
    const result = await call(translator());
    assert.equal(result.status_code, 200);
    if (name === 'validate') assert.equal(result.valid, true);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(request.method, 'POST');
    assert.equal(request.throw, false);
    const body = JSON.parse(request.body);
    assert.equal(body.model, LUNA);
    assert.equal(body.reasoning_effort, 'none');
    assert.equal(body.service_tier, 'default');
    assert.equal(body.max_completion_tokens, tokenLimit);
    assert.equal(body.stream, false);
    assert.equal(body.store, false);
    for (const forbidden of ['temperature', 'top_p', 'n', 'max_tokens', 'tools', 'web_search_options']) {
      assert.equal(Object.hasOwn(body, forbidden), false, `${forbidden} must be omitted`);
    }
  });

  for (const key of [undefined, '', '  \t\n']) {
    test(`${name} rejects ${key === undefined ? 'missing' : 'blank'} credentials before a request`, async () => {
      assertFailure(await call(translator({ api_key: key })));
      assert.equal(requests.length, 0);
    });
  }

  for (const host of [
    'http://api.openai.com',
    'https://api.openai.com.evil.example',
    'https://example.invalid',
    'http://127.0.0.1:11434',
    'https://api.openai.com:444',
    'https://offline-user:offline-password@api.openai.com',
  ]) {
    test(`${name} rejects a non-official or insecure Luna endpoint (${host})`, async () => {
      assertFailure(await call(translator({ host })));
      assert.equal(requests.length, 0);
    });
  }

  for (const status of [401, 403, 429, 500]) {
    test(`${name} preserves HTTP ${status} without retries or fallback`, async () => {
      respond = () => response('', { status, json: { error: { message: 'Synthetic API failure' } } });
      const result = await call(translator());
      assertFailure(result);
      assert.equal(result.status_code, status);
      assert.equal(requests.length, 1);
      assert.equal(JSON.parse(requests[0].body).model, LUNA);
    });
  }

  for (const [description, payload] of [
    ['missing choices', {}],
    ['empty choices', { choices: [] }],
    ['missing message', { choices: [{ finish_reason: 'stop' }] }],
    ['length-limited partial output', { choices: [{ finish_reason: 'length', message: { content: 'Partial translation' } }] }],
    ['content-filtered output', { choices: [{ finish_reason: 'content_filter', message: { content: 'Partial translation' } }] }],
    ['tool-call response', { choices: [{ finish_reason: 'tool_calls', message: { content: 'Unexpected tool call' } }] }],
    ['refusal', { choices: [{ finish_reason: 'stop', message: { content: 'Not a translation', refusal: 'Synthetic refusal' } }] }],
    ['empty content', { choices: [{ finish_reason: 'stop', message: { content: '' } }] }],
    ['whitespace-only content', { choices: [{ finish_reason: 'stop', message: { content: ' \n\t' } }] }],
    ['non-string content', { choices: [{ finish_reason: 'stop', message: { content: [] } }] }],
  ]) {
    test(`${name} does not treat ${description} as success`, async () => {
      respond = () => response('', { json: payload });
      assertFailure(await call(translator()));
      assert.equal(requests.length, 1);
    });
  }

  test(`${name} handles invalid JSON without leaking credentials or retrying`, async () => {
    respond = () => ({ status: 200, get json() { throw new Error('Synthetic malformed JSON'); } });
    const result = await call(translator());
    assertFailure(result);
    assert.equal(requests.length, 1);
    assert.equal(result.message.includes(FAKE_KEY), false);
  });

  test(`${name} handles a transport exception without retrying`, async () => {
    respond = () => { throw new Error('Synthetic transport failure'); };
    assertFailure(await call(translator()));
    assert.equal(requests.length, 1);
  });
}

test('auto-detection translation separates language code from translated text', async () => {
  respond = () => response('en\nこんにちは。');
  const result = await translator().service_translate('Hello.', 'auto', 'ja');
  assert.equal(result.status_code, 200);
  assert.equal(result.detected_language, 'en');
  assert.equal(result.translation, 'こんにちは。');
  assert.equal(requests.length, 1);
});

test('language list lookup remains local', async () => {
  const result = await translator().service_languages();
  assert.equal(result.status_code, 200);
  assert.ok(result.languages.includes('ja'));
  assert.equal(requests.length, 0);
});

test('clearing an existing API key prevents subsequent transmission', async () => {
  const service = translator();
  service.update_settings({ api_key: '' });
  assertFailure(await service.service_translate('Sample', 'en', 'ja'));
  assert.equal(requests.length, 0);
});

test('explicitly empty model is rejected instead of silently falling back', async () => {
  const service = translator();
  service.update_settings({ model: '  ' });
  assertFailure(await service.service_translate('Sample', 'en', 'ja'));
  assert.equal(requests.length, 0);
});

test('official URL paths are normalized to the fixed completion endpoint', async () => {
  await translator({ host: 'https://api.openai.com:443/ignored/path?query=value' })
    .service_translate('Sample', 'en', 'ja');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.openai.com/v1/chat/completions');
});

test('raw API and transport errors cannot echo credentials into the result', async () => {
  respond = () => response('', { status: 401, json: { error: { message: `Rejected ${FAKE_KEY}` } } });
  const apiResult = await translator().service_translate('Sample', 'en', 'ja');
  assertFailure(apiResult);
  assert.equal(apiResult.message.includes(FAKE_KEY), false);
  respond = () => { throw new Error(`Transport error for Authorization: Bearer ${FAKE_KEY}`); };
  const transportResult = await translator().service_translate('Sample', 'en', 'ja');
  assertFailure(transportResult);
  assert.equal(transportResult.message.includes(FAKE_KEY), false);
  assert.equal(requests.length, 2);
});

for (const output of ['English\nこんにちは', 'en', 'en\n  ', 'こんにちは']) {
  test(`malformed auto-detection output is rejected (${JSON.stringify(output)})`, async () => {
    respond = () => response(output);
    assertFailure(await translator().service_translate('Hello.', 'auto', 'ja'));
    assert.equal(requests.length, 1);
  });
}

test('public translate wrapper propagates truncated output as an error', async () => {
  respond = () => response('', {
    json: { choices: [{ finish_reason: 'length', message: { content: 'Partial translation' } }] },
  });
  const result = await translator().translate('Original sample', 'en', 'ja');
  assertFailure(result);
  assert.equal(requests.length, 1);
});

test('legacy custom-provider requests retain their existing request format', async () => {
  const service = translator({ model: 'custom-legacy-model', host: 'https://example.invalid' });
  const result = await service.service_translate('Sample', 'en', 'ja');
  assert.equal(result.status_code, 200);
  assert.equal(requests.length, 1);
  const body = JSON.parse(requests[0].body);
  assert.equal(body.model, 'custom-legacy-model');
  assert.equal(body.temperature, 0.3);
  assert.equal(Object.hasOwn(body, 'reasoning_effort'), false);
});

for (const [host, expectedUrl] of [
  ['gateway.invalid/proxy', 'https://gateway.invalid/proxy/v1/chat/completions'],
  ['https://gateway.invalid/proxy', 'https://gateway.invalid/v1/chat/completions'],
]) {
  test(`legacy custom-provider URL normalization is preserved (${host})`, async () => {
    const result = await translator({ model: 'custom-legacy-model', host })
      .service_translate('Sample', 'en', 'ja');
    assert.equal(result.status_code, 200);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, expectedUrl);
  });
}

// Execute the real exported factory from the Svelte component without mounting
// its unrelated UI and reactive background effects. TypeScript's AST identifies
// the complete function; this is not a copied implementation of its key logic.
function serviceFactory(settings) {
  const ts = require('typescript');
  const source = fs.readFileSync(path.join(root, 'src/ui/pages/Reactivity.svelte'), 'utf8');
  const script = source.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'Reactivity.svelte must have a script');
  const parsed = ts.createSourceFile('Reactivity.ts', script, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find((statement) =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === 'getTranslationService');
  assert.ok(declaration, 'the actual getTranslationService factory must be present');
  const code = esbuild.transformSync(declaration.getText(parsed), { loader: 'ts', format: 'cjs' }).code;
  const injected = {
    $settings: settings,
    SERVICES_INFO: { openai_translator: { requires_api_key: true } },
    DEFAULT_SETTINGS: { service_settings: {} },
    active_services: new Map(),
    service_uses: new Map(),
    getAPIKey: async () => FAKE_KEY,
    OpenaiTranslator,
    $all_languages: new Map(),
    formatLocale: (locale) => locale,
    plugin: { message_queue: () => {} },
    module: { exports: {} },
  };
  const construct = new Function(...Object.keys(injected), code + '\nreturn module.exports.getTranslationService;');
  return construct(...Object.values(injected));
}

for (const [mode, savedKey] of [
  ['password', 'offline-encrypted-placeholder'],
  ['local_only', ''],
  ['dont_save', null],
  ['dont_save', ''],
]) {
  test(`${mode} runtime key resolution leaves persisted settings unchanged (${JSON.stringify(savedKey)})`, async () => {
    const settings = {
      security_setting: mode,
      filtered_services: [],
      service_settings: {
        openai_translator: {
          host: 'api.openai.com', api_key: savedKey, model: LUNA,
          available_languages: ['en', 'ja'], validated: true,
        },
      },
    };
    const original = JSON.stringify(settings);
    const service = await serviceFactory(settings)('openai_translator');
    assert.ok(service instanceof OpenaiTranslator);
    assert.equal(JSON.stringify(settings), original);
    assert.equal(settings.service_settings.openai_translator.api_key, savedKey);
    const result = await service.service_translate('Sample', 'en', 'ja');
    assert.equal(result.status_code, 200);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.Authorization, `Bearer ${FAKE_KEY}`);
    assert.equal(JSON.stringify(settings).includes(FAKE_KEY), false);
  });
}
