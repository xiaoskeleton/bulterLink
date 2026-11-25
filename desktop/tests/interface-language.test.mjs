import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../app/src/main/assets/i18n.js', import.meta.url), 'utf8');

function load({ browserLocale, nativeLocale, saved } = {}) {
  const window = {
    interfaceEnglish: { '设置': 'Settings', '房间': 'Rooms' },
    ...(nativeLocale === undefined ? {} : {
      InterfaceLanguageHost: { locale: () => nativeLocale, get: () => '', set: value => writes.push(value) }
    })
  };
  const writes = [];
  const document = { documentElement: {}, body: { nodeType: 1, childNodes: [], closest: () => null, getAttribute: () => null } };
  const localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  let observe;
  class MutationObserver {
    constructor(callback) { observe = callback; }
    observe() {}
  }
  runInNewContext(source, { window, document, navigator: { language: browserLocale }, localStorage, MutationObserver });
  const element = {
    nodeType: 1, tagName: 'OPTION', childNodes: [], closest: () => null, getAttribute: () => null,
    hasAttribute: name => name === 'value' && Object.hasOwn(element, 'explicitValue'),
    get value() { return this.explicitValue ?? label.data; },
    set value(value) { this.explicitValue = value; }
  };
  const label = { nodeType: 3, parentElement: element, data: '房间' };
  element.childNodes.push(label);
  document.body.childNodes.push(element);
  return { locale: window.interfaceLanguage, document, writes, label, element,
    paint: () => observe([{ type: 'childList', addedNodes: [element] }]), saved: () => saved };
}

test('chooses by region, using English with a setup choice when the region is unavailable', () => {
  for (const [browserLocale, expected, choice] of [
    ['zh-CN', 'zh-CN', false], ['en-CN', 'zh-CN', false], ['zh-TW', 'en', false],
    ['en-US', 'en', false], ['zh-Hans', 'en', true], [undefined, 'en', true]
  ]) {
    const { locale, document } = load({ browserLocale });
    assert.equal(document.documentElement.lang, expected);
    assert.equal(locale.needsChoice(), choice);
  }
});

test('switching languages restores display labels and preserves implicit form values', () => {
  const { locale, document, element, label, paint, saved, writes } = load({ browserLocale: 'en-US', nativeLocale: 'zh-CN' });
  assert.equal(locale.language(), 'zh-CN');
  locale.choose('en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(label.data, 'Rooms');
  assert.equal(element.value, '房间');
  paint();
  locale.choose('zh-CN');
  assert.equal(label.data, '房间');
  assert.equal(element.value, '房间');
  assert.deepEqual(writes, ['en', 'zh-CN']);
  assert.equal(saved(), 'zh-CN');
  assert.equal(load({ browserLocale: 'en-US', saved: saved() }).locale.language(), 'zh-CN');
});
