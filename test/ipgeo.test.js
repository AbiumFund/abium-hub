import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ipGeo, ipCountry } from '../src/lib/view.js';

test('страна по IP в админке: флаг и название, локальные адреса без страны, экранирование', () => {
  assert.equal(ipCountry('137.184.184.52'), 'US');
  assert.match(ipGeo('137.184.184.52'), /🇺🇸.*Соединенные Штаты/);
  assert.match(ipGeo('137.184.184.52', 'en'), /United States/);
  assert.equal(ipCountry('127.0.0.1'), null);
  assert.equal(ipCountry('192.168.1.5'), null);
  assert.doesNotMatch(ipGeo('<script>'), /<script>/);
  assert.equal(ipGeo(''), '');
});
