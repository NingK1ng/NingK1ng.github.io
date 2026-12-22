import test from 'node:test';
import assert from 'node:assert/strict';
import { headingLead } from '../src/lib/wechat-headings.js';

test('WeChat chapter labels retain the author’s spelling and punctuation', () => {
  for (const label of ['Pt.2', 'PT. 2', 'pt2', '2', '02.', '3、', '３．']) {
    assert.deepEqual(headingLead(label + ' 数学框架', 'h2'), { label, rest:'数学框架' });
  }
  assert.deepEqual(headingLead('3.实验', 'h2'), { label:'3.', rest:'实验' });
});

test('only numbered subheads change to parenthesized Chinese ordinals', () => {
  for (const [number, label] of [['1.', '（一）'], ['０９、', '（九）'], ['10', '（十）'],
    ['11)', '（十一）'], ['20．', '（二十）'], ['23', '（二十三）']]) {
    assert.deepEqual(headingLead(number + ' 小节', 'h3'), { label, rest:'小节' });
  }
  for (const title of ['审稿人视角', 'Box 1：分析', 'BOX 2', 'Boxplot', '3D 模型',
    '2026 年', '3.14 的含义', '1.2.3', '（二）投影', 'PTSD', 'Pt.2.5 模型']) {
    for (const tag of ['h2', 'h3']) assert.equal(headingLead(title, tag), null, title);
  }
});
