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
