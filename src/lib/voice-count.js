import { diffChars } from 'diff';

const HAN = /\p{Script=Han}/gu;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function voiceSnapshot(voice) {
  if (typeof voice?.text !== 'string' || !Array.isArray(voice.ranges)) return null;
  let end = 0;
  const ranges = voice.ranges.filter(range => {
    if (!Array.isArray(range)) return false;
    const [from, to, day] = range;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
        from < end || to <= from || to > voice.text.length || !DAY.test(day)) return false;
    end = to;
    return true;
  });
  return ranges.length ? { text: voice.text, ranges } : null;
}

export function reconcileVoice(input, text) {
  const voice = voiceSnapshot(input);
  if (!voice || voice.text === text) return voice;
  const diff = diffChars(voice.text, text, { maxEditLength: 3000, timeout: 150 })
    ?? commonEdges(voice.text, text);
  const ranges = [];
  let oldPos = 0;
  let newPos = 0;
  let index = 0;
  for (const part of diff) {
    const length = part.value.length;
    if (!part.added && !part.removed) {
      const end = oldPos + length;
      while (index < voice.ranges.length && voice.ranges[index][1] <= oldPos) index++;
      for (let i = index; i < voice.ranges.length && voice.ranges[i][0] < end; i++) {
        const [from, to, day] = voice.ranges[i];
        ranges.push([newPos + Math.max(from - oldPos, 0), newPos + Math.min(to - oldPos, length), day]);
      }
    }
    if (!part.added) oldPos += length;
    if (!part.removed) newPos += length;
  }
  return voiceSnapshot({ text, ranges });
}

function commonEdges(previous, current) {
  let start = 0;
  while (start < previous.length && start < current.length && previous[start] === current[start]) start++;
  let left = previous.length;
  let right = current.length;
  while (left > start && right > start && previous[left - 1] === current[right - 1]) {
    left--;
    right--;
  }
  return [
    { value: previous.slice(0, start) },
    { value: previous.slice(start, left), removed: true },
    { value: current.slice(start, right), added: true },
    { value: previous.slice(left) },
  ];
}

export function countVoiceByDay(voice) {
  const counts = {};
  if (!voice) return counts;
  for (const [from, to, day] of voice.ranges) {
    const count = voice.text.slice(from, to).match(HAN)?.length ?? 0;
    if (count) counts[day] = (counts[day] ?? 0) + count;
  }
  return counts;
}
