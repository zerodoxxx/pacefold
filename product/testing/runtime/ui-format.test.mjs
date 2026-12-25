import assert from 'node:assert/strict';
import test from 'node:test';
import {formatDay, formatRange} from '../../live/ui.js';

// The helpers follow the machine's locale; pin it so the wording is the same everywhere.
const Native = Intl.DateTimeFormat;
Intl.DateTimeFormat = function (locale, options) { return new Native(locale ?? 'en-GB', options); };

const now = new Date(2026, 11, 25);
// ICU versions differ in commas and spacing, not in the parts a person reads.
const plain = text => text.replace(/,/g, '').replace(/\s+/g, ' ');

test('dates read as the same local day, with the year only when it differs', () => {
  assert.equal(plain(formatDay('2026-12-24', {now})), 'Thu 24 Dec');
  assert.equal(plain(formatDay('2025-12-24', {now})), 'Wed 24 Dec 2025');
  assert.equal(plain(formatRange('2026-12-01', '2026-12-23', {now})), 'Tue 1 Dec – Wed 23 Dec');
  assert.equal(plain(formatRange('2025-12-29', '2026-01-04', {now})), 'Mon 29 Dec 2025 – Sun 4 Jan 2026');
  assert.equal(formatDay('2026-02-30', {now}), '2026-02-30');
});
