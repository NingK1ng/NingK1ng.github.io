import assert from 'node:assert/strict';
import test from 'node:test';
import { scanMath } from '../src/scripts/math-input.js';

const last = text => scanMath(text, text.length - 1, text.length);

test('manual dollar input waits for a closing delimiter of the same length', () => {
  assert.deepEqual(last('$$x^2$'), { start: 0, size: 2 });
  assert.deepEqual(last('$$x^2$$'), { start: 0, size: 2, end: 7, value: 'x^2' });
  assert.deepEqual(last('$x^2$'), { start: 0, size: 1, end: 5, value: 'x^2' });
  assert.equal(last('$$ x_i + y_j $$').value, 'x_i + y_j');
});

test('adding the opening delimiter last targets only the wrapped equation', () => {
  const source = '之前 $a$，现在 $$x_i=y_j$$ 之后';
  const at = source.indexOf('$$');
  assert.equal(scanMath(source, at + 1, at + 2).value, 'x_i=y_j');
  assert.equal(last('$$x$$ 另一个未完成的 $').end, undefined);
});

test('multiline TeX is preserved without a 500-character input-rule limit', () => {
  const aligned = '\\begin{aligned}\nx_i &= y_j \\\\\nz &= \\sqrt{a+b}\n\\end{aligned}';
  assert.equal(last('$$\n' + aligned + '\n$$').value, aligned);
  const sum = 'x_{i}+y_{i}+'.repeat(80) + 'z';
  assert.equal(last('$$' + sum + '$$').value, sum);
});

test('prices, code, escapes and embedded objects cannot accidentally close math', () => {
  for (const text of ['price $5 and $', '\\$5 + x$', '`$$x$$', '$x\uFFFCy$', '$$x\uFFFCy$$', '$x\n+y$']) {
    assert.equal(last(text)?.end, undefined);
  }
  assert.equal(last('$$a+\\text{\\$5}$$').value, 'a+\\text{\\$5}');
});
