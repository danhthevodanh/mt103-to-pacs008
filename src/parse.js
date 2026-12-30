// Reads a raw SWIFT MT103 (FIN format) into sender, receiver, UETR and an ordered list of fields.

export class ParseError extends Error {}

const REPEATABLE = new Set(['13C', '23E', '71F']);
const MANDATORY = ['20', '23B', '32A', '50', '59', '71A'];

// A logical terminal address has 12 characters: BIC8 + terminal code + branch.
const bicFromLt = (lt) => lt.slice(0, 8) + (lt.slice(9, 12) === 'XXX' ? '' : lt.slice(9, 12));

export function parse(input) {
  const text = input.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new ParseError('Paste an MT103 message.');

  // XML 1.0 cannot carry control characters or half surrogate pairs.
  const hidden = text.match(/[\u0000-\u0009\u000b-\u001f\ufffe\uffff]|\p{Cs}/u);
  if (hidden) throw new ParseError(`The message has a hidden character (U+${hidden[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}). Remove it.`);

  const starts = text.split('{4:').length - 1;
  if (starts !== 1) throw new ParseError(starts ? 'Paste one message at a time.' : 'Block 4 ({4:) is missing.');
  const [head, tail] = text.split('{4:');
  const end = tail.search(/^-\}/m);
  if (end < 0) throw new ParseError('Block 4 has no end mark (-}). The message may be cut off.');

  const block1 = head.match(/\{1:F01([A-Z0-9]{12})\d{10}\}/);
  if (!block1) throw new ParseError('Block 1 ({1:F01…}) is missing or not valid.');
  // Input messages name the receiver. Output messages carry the sender inside the MIR.
  const sent = head.match(/\{2:I(\d{3})([A-Z0-9]{12})[^{}]*\}/);
  const received = head.match(/\{2:O(\d{3})\d{4}\d{6}([A-Z0-9]{12})[^{}]*\}/);
  const block2 = sent ?? received;
  if (!block2) throw new ParseError('Block 2 ({2:I103…} or {2:O103…}) is missing or not valid.');
  if (block2[1] !== '103') throw new ParseError(`This is an MT${block2[1]}. Only MT103 is supported.`);
  const [here, there] = [bicFromLt(block1[1]), bicFromLt(block2[2])];

  const header = Object.fromEntries([...head.matchAll(/\{(\d{3}):([^{}]*)\}/g)].map((m) => [m[1], m[2]]));

  const fields = [];
  for (const line of tail.slice(0, end).split('\n')) {
    const m = line.match(/^:(\d{2})([A-Z]?):(.*)$/);
    if (m) fields.push({ tag: m[1] + m[2], num: m[1], opt: m[2], lines: [m[3].trimEnd()] });
    else if (fields.length) fields.at(-1).lines.push(line.trimEnd());
    else if (line.trim()) throw new ParseError(`Text before the first field: "${line}"`);
  }
  for (const f of fields) {
    while (f.lines.length > 1 && !f.lines.at(-1)) f.lines.pop();
    f.value = f.lines.join('\n');
  }

  for (const want of MANDATORY) {
    if (!fields.some((f) => f.value && (f.tag === want || f.num === want))) {
      throw new ParseError(`Mandatory field ${want.length === 2 && want !== '20' ? want + 'a' : want} is missing.`);
    }
  }
  const seen = new Set();
  for (const f of fields) {
    // 50A and 50K are two options of one field, so agents and parties are unique by number.
    const key = /^5/.test(f.num) ? f.num : f.tag;
    if (seen.has(key) && !REPEATABLE.has(f.tag)) throw new ParseError(`Field ${f.tag} occurs more than one time.`);
    seen.add(key);
  }

  return { sender: sent ? here : there, receiver: sent ? there : here, header, fields };
}
