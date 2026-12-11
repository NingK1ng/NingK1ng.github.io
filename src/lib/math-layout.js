// remark-math parses a same-line double-dollar pair as inlineMath. Preserve
// the author's delimiter when turning that paragraph into display blocks.
const displayIntro = /(?:核心公式|主公式|基本公式|关键公式|动力学方程|控制方程|演化方程|微分方程|方程组|推导结果)(?:是|为|如下)?[：:]\s*$/;
const completeFormula = /[=<>]|\\(?:frac|sum|int|begin|leq?|geq?|approx|equiv)\b/;

export function layoutMath(tree, file, dictation = false) {
  const source = String(file.value ?? '');

  function split(paragraph) {
    const blocks = [];
    let prose = [];
    let afterInferredDisplay = false;
    function flush() {
      if (prose.some(node => node.type !== 'text' || node.value.trim())) {
        blocks.push({ ...paragraph, children: prose });
      }
      prose = [];
    }
    for (const node of paragraph.children) {
      const markedDisplay = node.type === 'inlineMath' && node.position &&
        source.startsWith('$$', node.position.start.offset);
      const leading = prose.at(-1);
      const inferredDisplay = dictation && !markedDisplay && node.type === 'inlineMath' &&
        leading?.type === 'text' && displayIntro.test(leading.value) && completeFormula.test(node.value);
      if (markedDisplay || inferredDisplay) {
        flush();
        blocks.push({
          type: 'math', meta: null, value: node.value, position: node.position,
          data: {
            hName: 'pre',
            hChildren: [{
              type: 'element', tagName: 'code',
              properties: { className: ['language-math', 'math-display'] },
              children: [{ type: 'text', value: node.value }],
            }],
          },
        });
        afterInferredDisplay = inferredDisplay;
      } else {
        // A sentence terminator on the end of the dictated equation belongs
        // to the display, rather than the first line of the explanation.
        const value = afterInferredDisplay && node.type === 'text' ?
          node.value.replace(/^[ \t]*(?:[。．]|\.(?=\s|$))[ \t]*/, '') : undefined;
        prose.push(value === undefined ? node : { ...node, value });
        afterInferredDisplay = false;
      }
    }
    if (!blocks.length) return [paragraph];
    flush();
    return blocks;
  }

  function visit(parent) {
    parent.children = parent.children.flatMap(node => {
      if (node.type === 'paragraph') return split(node);
      if (['blockquote', 'list', 'listItem'].includes(node.type)) visit(node);
      return [node];
    });
  }

  visit(tree);
}

export function remarkMathLayout() {
  return layoutMath;
}
