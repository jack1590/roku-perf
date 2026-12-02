import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBsprof } from '../src/manifest.js';

const base = 'title=App\nmajor_version=1\n';

test('withBsprof appends network streaming with memory and lines by default', () => {
  const out = withBsprof(base);
  assert.match(out, /^title=App$/m);
  assert.match(out, /^bsprof_enable=1$/m);
  assert.match(out, /^bsprof_data_dest=network$/m);
  assert.match(out, /^bsprof_enable_mem=1$/m);
  assert.match(out, /^bsprof_enable_lines=1$/m);
  assert.doesNotMatch(out, /bsprof_pause_on_start|bsprof_sample_ratio/);
});

test('withBsprof replaces existing bsprof lines instead of duplicating them', () => {
  const out = withBsprof(`${base}bsprof_enable=0\r\nbsprof_data_dest=local\nbs_const=x=true\n`, { memory: false });
  assert.equal(out.match(/bsprof_enable=/g)?.length, 1);
  assert.match(out, /^bsprof_enable=1$/m);
  assert.match(out, /^bsprof_data_dest=network$/m);
  assert.match(out, /^bsprof_enable_mem=0$/m);
  assert.match(out, /^bs_const=x=true$/m);
});

test('withBsprof writes pause_on_start and sample_ratio when given', () => {
  const out = withBsprof(base, { pauseOnStart: true, sampleRatio: 0.25 });
  assert.match(out, /^bsprof_pause_on_start=1$/m);
  assert.match(out, /^bsprof_sample_ratio=0.25$/m);
});

test('withBsprof rejects a sample ratio outside (0, 1]', () => {
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => withBsprof(base, { sampleRatio: bad }), { code: 'bad_option' });
  }
});
