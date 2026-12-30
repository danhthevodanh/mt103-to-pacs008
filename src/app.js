import { convert } from './convert.js';
import { parse, ParseError } from './parse.js';
import { samples } from './samples.js';

const $ = (id) => document.getElementById(id);
const LABEL = { ok: 'Mapped', review: 'Check', lost: 'Not carried', block: 'Blocked' };
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function applyFix(row) {
  const text = $('input').value.replace(/\r\n?/g, '\n');
  const f = parse(text).fields.find((x) => x.tag === row.tag);
  $('input').value = text.replace(`:${f.tag}:${f.value}`, () => row.fix);
  update();
  $('input').focus();
}

function renderRow(row) {
  const outcome = make('td', { className: 'outcome' }, make('strong', { textContent: LABEL[row.status] }));
  if (row.note) outcome.append(make('div', { textContent: row.note }));
  if (row.fix) {
    const use = make('button', { type: 'button', textContent: `Use this for field ${row.tag}` });
    use.addEventListener('click', () => applyFix(row));
    outcome.append(make('div', { className: 'fix' }, 'Proposed repair. Check the town and the country first.', make('pre', { textContent: row.fix }), use));
  }
  const tr = make('tr', {}, make('th', { scope: 'row', textContent: row.tag }), make('td', { className: 'value', textContent: row.value }),
    make('td', { className: 'target', textContent: row.to || '–' }), outcome);
  tr.dataset.status = row.status;
  return tr;
}

function setVerdict(status, text) {
  $('verdict').dataset.status = status;
  $('verdict').textContent = text;
}

function update() {
  let result;
  try {
    result = convert($('input').value);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    $('output').hidden = true;
    return setVerdict('block', e.message);
  }
  $('output').hidden = false;
  const n = (s) => result.rows.filter((r) => r.status === s).length;
  const open = n('review') + n('lost');
  if (n('block')) setVerdict('block', `${count(n('block'), 'problem blocks', 'problems block')} this payment.`);
  else if (open) setVerdict('review', `No blocking problem found. ${count(open, 'item needs', 'items need')} a check.`);
  else setVerdict('ok', 'No problem found.');
  $('rows').replaceChildren(...['block', 'lost', 'review', 'ok'].flatMap((s) => result.rows.filter((r) => r.status === s)).map(renderRow));
  $('xml').textContent = result.xml;
}

$('sample').append(...Object.keys(samples).map((name) => new Option(name)));
$('sample').addEventListener('change', () => { $('input').value = samples[$('sample').value]; update(); });
$('input').addEventListener('input', update);
$('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([$('xml').textContent], { type: 'application/xml' }));
  make('a', { href: url, download: 'pacs.008.xml' }).click();
  URL.revokeObjectURL(url);
});
$('input').value = samples[$('sample').value];
update();
