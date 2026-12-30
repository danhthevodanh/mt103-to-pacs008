import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert, validIban } from '../src/convert.js';
import { parse, ParseError } from '../src/parse.js';
import { samples } from '../src/samples.js';

const [blocked, good, full, broken] = Object.values(samples);
const at = (r, tag, status) => r.rows.filter((x) => x.tag === tag && (!status || x.status === status));
const blocks = (r) => r.rows.filter((x) => x.status === 'block');

test('sender and receiver come from the headers, for sent and received messages', () => {
  assert.deepEqual([parse(good).sender, parse(good).receiver], ['AAAAVNVX', 'BBBBDEFF']);
  const received = good.replace(/^\{1:.*?\}\{2:.*?\}/, '{1:F01BBBBDEFFAXXX0000000000}{2:O1031200261216AAAAVNVXA0010000000000261216' + '1300N}');
  assert.deepEqual([parse(received).sender, parse(received).receiver], ['AAAAVNVX001', 'BBBBDEFF']);
});

test('input that is not one complete MT103 is refused', () => {
  for (const bad of ['', 'hello', good + good, good.replace('-}', ''), good.replace('I103', 'I202'), good.replace(/:71A:SHA\n/, ''),
    good.replace(':71A:SHA', ':71A:SHA\n:71A:OUR'), good.replace(':71A:SHA', ':71A:SHA\n:50A:AAAAVNVX')]) {
    assert.throws(() => convert(bad), ParseError);
  }
});

test('structured parties give town and country and no blocking issue', () => {
  const r = convert(good);
  assert.deepEqual(blocks(r), []);
  assert.match(r.xml, /<TwnNm>HO CHI MINH CITY<\/TwnNm>\s*<Ctry>VN<\/Ctry>\s*<AdrLine>45 NGUYEN HUE STREET<\/AdrLine>/);
  assert.match(r.xml, /<IBAN>DE89370400440532013000<\/IBAN>/);
  assert.match(r.xml, /<EndToEndId>PO-7781<\/EndToEndId>/);
});

test('free-text addresses block, and the proposed repair clears the block', () => {
  const r = convert(blocked);
  assert.equal(blocks(r).length, 2);
  let text = blocked;
  for (const row of blocks(r)) {
    const f = parse(text).fields.find((x) => x.tag === row.tag);
    text = text.replace(`:${f.tag}:${f.value}`, row.fix);
  }
  const fixed = convert(text);
  assert.deepEqual(blocks(fixed), []);
  assert.match(fixed.xml, /<TwnNm>HAMBURG<\/TwnNm>\s*<Ctry>DE<\/Ctry>/);
  assert.match(fixed.xml, /20457/); // the postcode moves; it is not deleted
});

test('no repair is proposed when the country is not clear', () => {
  const us = blocked.replace('20457 HAMBURG, GERMANY', 'WILMINGTON DE');
  assert.equal(at(convert(us), '59', 'block')[0].fix, null);
});

test('every source field has a row, and lost text is always reported', () => {
  for (const [name, text] of Object.entries(samples)) {
    const r = convert(text);
    for (const f of parse(text).fields) {
      const mine = at(r, f.tag);
      assert.ok(mine.length, `${name}: ${f.tag} has no row`);
      if (['23B', '32A', '33B', '36', '71A', '71F'].includes(f.tag)) continue; // reformatted values
      const flagged = mine.filter((x) => x.status !== 'ok').map((x) => x.value).join(' ');
      const plain = r.xml.replace(/&amp;/g, '&');
      for (const word of f.value.match(/[A-Z0-9]{5,}/g) ?? []) {
        const birthDate = word.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
        assert.ok(plain.includes(word) || plain.includes(birthDate) || flagged.includes(word) || word === 'ORDERRES', `${name}: ${f.tag} lost "${word}" silently`);
      }
    }
  }
});

test('text put at any position is in the XML or in a row that is not "ok"', () => {
  for (const [name, text] of Object.entries(samples)) {
    for (const mark of ['ZQXJ', '/ZQXJ/', '\nZQXJ', '\n//ZQXJ', '\n:77T:ZQXJ', '\n:51A:ZQXJDEFF', '\n:55A:/ZQXJ\nAAAADEFF']) {
      for (let p = text.indexOf('{4:') + 4; p < text.length - 2; p++) {
        let r;
        try { r = convert(text.slice(0, p) + mark + text.slice(p)); } catch (e) { assert.ok(e instanceof ParseError, e.stack); continue; }
        const reported = r.rows.some((x) => x.status !== 'ok' && x.value.includes('ZQXJ')) || at(r, '32A', 'block').length;
        assert.ok(r.xml.includes('ZQXJ') || reported, `${name}: silent loss at "${text.slice(p - 12, p)}" + "${mark}"`);
      }
    }
  }
});

test('amounts are exact strings', () => {
  const r = convert(good.replaceAll('EUR48250,00', 'EUR99999999999,99'));
  assert.match(r.xml, /<IntrBkSttlmAmt Ccy="EUR">99999999999\.99</);
  assert.match(convert(good.replaceAll('EUR48250,00', 'JPY5000,')).xml, /Ccy="JPY">5000</);
});

test('the broken sample reports each error', () => {
  const r = convert(broken);
  const notes = blocks(r).map((x) => x.note).join('\n');
  for (const part of ['UETR', 'no "//"', 'not a real date', 'JPY allows 0', 'D75', 'E13', '"UK" is not']) assert.ok(notes.includes(part), part);
  assert.match(at(r, '59F', 'review')[0].note, /check digits/);
  assert.equal(at(r, '26T', 'lost').length, 1);
});

test('charges, cover and party identifiers map to their elements', () => {
  const r = convert(full);
  assert.deepEqual(blocks(r), []);
  for (const part of ['<SttlmMtd>COVE<', '<ChrgBr>SHAR<', '<XchgRate>1.081081<', '<BirthDt>1990-05-21<', '<Cd>NIDN<', 
    '<InstrInf>CREDIT SAME DAY IF POSSIBLE AND ADVISE BENEFICIARY<', '<Cd>PHOB<']) assert.ok(r.xml.includes(part), part);
  assert.equal(at(r, '13C', 'lost').length, 1);
});

test('special characters are escaped and reported; hidden characters are refused', () => {
  const r = convert(good.replace('NORDLICHT ROESTEREI', '<b>"A" & B'));
  assert.ok(r.xml.includes('&lt;b&gt;&quot;A&quot; &amp; B'));
  assert.ok(blocks(r).some((x) => /set x/.test(x.note)));
  for (const c of ['\u0001', '\t', '\ud800']) assert.throws(() => convert(good.replace('NORDLICHT', c)), ParseError);
});

test('charge rules', () => {
  assert.ok(blocks(convert(good.replace(':71A:SHA', ':71A:BEN'))).some((x) => /E15/.test(x.note)));
  assert.ok(blocks(convert(good.replace(':71A:SHA', ':71A:ABC'))).length);
  assert.ok(blocks(convert(good.replace(':33B:EUR48250,00\n', '').replace(':71A:SHA', ':71A:SHA\n:71F:EUR1,'))).some((x) => /D51/.test(x.note)));
});

test('address limits', () => {
  assert.ok(blocks(convert(good.replace('3/DE/HAMBURG', '3/DE'))).some((x) => /no town/.test(x.note)));
  assert.ok(blocks(convert(good.replace('3/DE/HAMBURG', '3/DE/ABCDEFGHIJKLMNOPQRST\n3/ABCDEFGHIJKLMNOPQRST'))).some((x) => /limit is 35/.test(x.note)));
});

test('IBAN check digits', () => {
  assert.ok(validIban('GB82WEST12345698765432'));
  assert.ok(!validIban('GB82WEST12345698765433'));
});
