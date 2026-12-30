// Maps a parsed MT103 to pacs.008.001.08 and records what happened to every source field.
import { parse } from './parse.js';
import { readTownAndCountry, suggestStructured, isCountry } from './address.js';

const NS = 'urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08';
const BIC = /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
const UETR = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const CHARGE_BEARER = { OUR: 'DEBT', SHA: 'SHAR', BEN: 'CRED' };
const CLEARING = { FW: 'USABA', CP: 'USPID', SC: 'GBDSC', BL: 'DEBLZ', AT: 'ATBLZ', AU: 'AUBSB', CC: 'CACPA', HK: 'HKNCC', IN: 'INFSC', SW: 'CHBCC' };
const PERSON_ID = new Set(['ARNU', 'CCPT', 'DRLC', 'NIDN', 'SOSE']);
const ID_CODES = new Set([...PERSON_ID, 'CUST', 'EMPL', 'TXID']);
const ADDRESS_RULE = 'Free-text address. Not accepted since 14 November 2026: town and country must have their own elements.';

// ---- XML ----
const el = (tag, content, attrs) => ({ tag, content, attrs });
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function render(node, pad = '') {
  if (!node) return '';
  const { tag, content, attrs = {} } = node;
  const open = pad + '<' + tag + Object.entries(attrs).map(([k, v]) => ` ${k}="${escape(v)}"`).join('') + '>';
  if (typeof content === 'string') return content ? `${open}${escape(content)}</${tag}>\n` : '';
  const inner = content.flat(Infinity).map((c) => render(c, pad + '  ')).join('');
  return inner ? `${open}\n${inner}${pad}</${tag}>\n` : '';
}

// ---- Values ----
export function validIban(s) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55);
  return BigInt(digits) % 97n === 1n;
}
// Amounts stay strings: a float would change some of them.
function readAmount(s) {
  const m = s.match(/^([A-Z]{3})(\d+),(\d*)$/);
  if (!m || s.length > 18) return null;
  return { ccy: m[1], value: m[2].replace(/^0+(?=\d)/, '') + (m[3] ? '.' + m[3] : ''), decimals: m[3].length };
}
function readDate(yymmdd) {
  const iso = `20${yymmdd.slice(0, 2)}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
  return isRealDate(iso) ? iso : null;
}
function isRealDate(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(iso);
}
const chunks = (s, n) => s.match(new RegExp(`.{1,${n}}`, 'gs')) ?? [];

/**
 * Returns { xml, rows }. Each row is { tag, value, to, status, note, fix? }.
 * status: ok | review (a person must check it) | lost (not in the XML) | block (would be refused)
 */
export function convert(input, now = new Date()) {
  const msg = parse(input);
  const rows = [];
  const add = (f, value, to, status = 'ok', note = '', fix) => rows.push({ tag: f.tag, value, to, status, note, fix });
  const get = (num) => msg.fields.find((f) => f.num === num || f.tag === num);
  const all = (tag) => msg.fields.filter((f) => f.tag === tag);

  const amount = (f, tag, raw = f.value) => {
    const a = readAmount(raw);
    if (!a) { add(f, raw, '', 'block', 'The amount is not valid. Expected a currency and a decimal comma, for example EUR1250,00.'); return null; }
    let limit;
    try { limit = new Intl.NumberFormat('en', { style: 'currency', currency: a.ccy }).resolvedOptions().maximumFractionDigits; } catch { limit = 2; }
    const tooFine = a.decimals > limit;
    add(f, raw, tag, tooFine ? 'block' : 'ok', tooFine ? `${a.ccy} allows ${limit} decimals.` : '');
    return { ...a, node: (name) => el(name, a.value, { Ccy: a.ccy }) };
  };

  const accountNode = (tag, id) => id && el(tag, [el('Id', [validIban(id) ? el('IBAN', id) : el('Othr', [el('Id', id)])])]);
  const reportAccount = (f, id, to) => {
    if (id.length > 34) { add(f, id, '', 'block', 'The account has more than 34 characters.'); return false; }
    const brokenIban = !validIban(id) && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(id);
    add(f, id, `${to}/Id/${validIban(id) ? 'IBAN' : 'Othr/Id'}`, brokenIban ? 'review' : 'ok',
      brokenIban ? 'This looks like an IBAN, but its check digits are wrong.' : '');
    return true;
  };
  const freeAddress = (lines) => lines.length ? el('PstlAdr', lines.map((l) => el('AdrLine', l))) : null;

  // ---- Banks (52, 53, 54, 55, 56, 57) ----
  function agent(f, tag) {
    const lines = f.lines.filter(Boolean);
    let account = '', clearing = null;
    if (lines[0]?.startsWith('//')) {
      const raw = lines.shift();
      const [code, member] = [raw.slice(2, 4), raw.slice(4)];
      if (CLEARING[code] && member) {
        clearing = el('ClrSysMmbId', [el('ClrSysId', [el('Cd', CLEARING[code])]), el('MmbId', member)]);
        add(f, raw, `${tag}/FinInstnId/ClrSysMmbId`);
      } else add(f, raw, '', 'lost', 'This clearing code has no mapping here.');
    } else if (lines[0]?.startsWith('/')) {
      account = lines.shift().replace(/^\/([CD]\/)?/, '');
      if (account && !reportAccount(f, account, tag + 'Acct')) account = '';
    }
    let who = [];
    if (f.opt === 'A') {
      const bic = lines.shift() ?? '';
      if (BIC.test(bic)) { who = [el('BICFI', bic)]; add(f, bic, `${tag}/FinInstnId/BICFI`); }
      else add(f, bic, '', 'block', 'This is not a valid BIC.');
      if (lines.length) add(f, lines.join('\n'), '', 'lost', 'Option A has only an account and a BIC.');
    } else if (f.opt === 'D' && lines.length) {
      const [name, ...address] = lines;
      who = [el('Nm', name), freeAddress(address)];
      add(f, name, `${tag}/FinInstnId/Nm`);
      if (address.length) add(f, address.join('\n'), `${tag}/FinInstnId/PstlAdr/AdrLine`, 'block', ADDRESS_RULE + ' Use option A with a BIC.');
    } else if (lines.length) add(f, lines.join('\n'), '', 'lost', 'A branch location has no safe target element.');
    if (!who.length && !clearing && f.tag !== '53B') add(f, f.value, tag, 'block', 'The bank has no usable BIC, name or clearing code.');
    return {
      identified: who.length > 0 || clearing !== null,
      account,
      nodes: [el(tag, [el('FinInstnId', [f.opt === 'A' ? who : null, clearing, f.opt === 'A' ? null : who])]), accountNode(tag + 'Acct', account)],
    };
  }
  const bank = (tag, bic) => el(tag, [el('FinInstnId', [el('BICFI', bic)])]);
  const agentOr = (num, tag, fallback) => (get(num) ? agent(get(num), tag).nodes : fallback && bank(tag, fallback));

  // ---- Customers (50, 59) ----
  function party(f, tag) {
    const lines = f.lines.filter(Boolean);
    let account = '';
    const ids = [];
    if (lines[0]?.startsWith('/')) {
      account = lines.shift().slice(1);
      if (account && !reportAccount(f, account, tag + 'Acct')) account = '';
    } else if (f.tag === '50F') {
      const raw = lines.shift() ?? '';
      const m = raw.match(/^([A-Z]{4})\/([A-Z]{2})\/(.+)$/);
      if (m && ID_CODES.has(m[1])) ids.push({ code: m[1], issuer: m[2], id: m[3], raw });
      else add(f, raw, '', 'block', '50F must start with an account (/…) or an identifier (CODE/COUNTRY/…).');
    }
    const acct = accountNode(tag + 'Acct', account);

    if (f.opt === 'A') {
      const bic = lines.shift() ?? '';
      const ok = BIC.test(bic);
      add(f, bic, ok ? `${tag}/Id/OrgId/AnyBIC` : '', ok ? 'ok' : 'block', ok ? '' : 'This is not a valid BIC.');
      if (lines.length) add(f, lines.join('\n'), '', 'lost', 'Option A has only an account and a BIC.');
      return [el(tag, [ok && el('Id', [el('OrgId', [el('AnyBIC', bic)])])]), acct];
    }

    if (f.opt !== 'F') {
      const [name = '', ...address] = lines;
      add(f, name, `${tag}/Nm`, name ? 'ok' : 'block', name ? '' : 'The name is missing.');
      if (address.length) {
        const fix = suggestStructured(f, { account, name, address });
        add(f, address.join('\n'), `${tag}/PstlAdr/AdrLine`, 'block', ADDRESS_RULE, fix);
      } else add(f, '(no address)', '', 'review', 'The message has no address for this party.');
      return [el(tag, [el('Nm', name), freeAddress(address)]), acct];
    }

    const byNo = {};
    for (const line of lines) {
      const m = line.match(/^([1-8])\/(.+)$/);
      if (m) (byNo[m[1]] ??= []).push(m[2]);
      else add(f, line, '', 'lost', 'The line does not start with a number from 1/ to 8/.');
    }
    const name = (byNo[1] ?? []).join(' ');
    add(f, name, `${tag}/Nm`, name ? 'ok' : 'block', name ? '' : 'Line 1/ (name) is missing.');

    const street = byNo[2] ?? [];
    const place = readTownAndCountry(byNo[3] ?? []);
    if (street.length > 2) add(f, street.join('\n'), `${tag}/PstlAdr/AdrLine`, 'block', 'Only two address lines are allowed next to a town and a country.');
    else if (street.length) add(f, street.join('\n'), `${tag}/PstlAdr/AdrLine`);
    let address;
    if (place.problem) {
      add(f, (byNo[3] ?? []).join('\n') || '(no 3/ line)', `${tag}/PstlAdr/AdrLine`, 'block', place.problem);
      address = freeAddress([...street, ...(byNo[3] ?? [])]);
    } else {
      const digits = /\d/.test(place.town);
      add(f, byNo[3].join('\n'), `${tag}/PstlAdr/TwnNm + Ctry`, digits ? 'review' : 'ok', digits ? 'The town contains digits. A postcode may be in the town name.' : '');
      address = el('PstlAdr', [el('TwnNm', place.town), el('Ctry', place.country), street.map((l) => el('AdrLine', l))]);
    }

    for (const [no, code] of [['6', 'CUST'], ['7', 'NIDN']]) {
      if (!byNo[no]) continue;
      const raw = byNo[no].join(' ');
      const m = raw.match(/^([A-Z]{2})\/(.+)$/);
      if (m) ids.push({ code, issuer: m[1], id: m[2], raw });
      else add(f, raw, '', 'lost', `Line ${no}/ must be COUNTRY/identifier.`);
    }
    let birth = null;
    if (byNo[4] || byNo[5]) {
      const raw = [...(byNo[4] ?? []), ...(byNo[5] ?? [])].join('\n');
      const date = (byNo[4]?.[0] ?? '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      const [country, ...city] = (byNo[5]?.[0] ?? '').split('/');
      if (/^\d{4}-/.test(date) && isRealDate(date) && isCountry(country) && city.join('/')) {
        birth = el('DtAndPlcOfBirth', [el('BirthDt', date), el('CityOfBirth', city.join('/')), el('CtryOfBirth', country)]);
        add(f, raw, `${tag}/Id/PrvtId/DtAndPlcOfBirth`);
      } else add(f, raw, '', 'lost', 'pacs.008 needs a full birth date, city and country together.');
    }
    if (byNo[8]) add(f, byNo[8].join('\n'), '', 'lost', 'Line 8/ (additional information) has no target element.');

    const kind = birth || ids.some((i) => PERSON_ID.has(i.code)) ? 'PrvtId' : 'OrgId';
    const idNodes = ids.filter((i) => {
      const fits = i.id.length <= 35;
      add(f, i.raw, fits ? `${tag}/Id/${kind}/Othr` : '', fits ? 'ok' : 'lost', fits ? '' : 'The identifier has more than 35 characters.');
      return fits;
    }).map((i) => el('Othr', [el('Id', i.id), el('SchmeNm', [el('Cd', i.code)]), el('Issr', i.issuer)]));
    return [el(tag, [el('Nm', name), address, el('Id', [el(kind, [birth, idNodes])])]), acct];
  }

  // ---- References ----
  const uetr = msg.header['121'];
  const uetrOk = UETR.test(uetr ?? '');
  rows.push({ tag: '121', value: uetr ?? '(missing)', to: uetrOk ? 'PmtId/UETR' : '', status: uetrOk ? 'ok' : 'block',
    note: uetrOk ? '' : 'The UETR (payment tracking ID) is missing or not a version 4 UUID. This tool does not invent one.' });
  const f20 = get('20');
  const refOk = f20.value.length <= 16 && !/^\/|\/$|\/\//.test(f20.value);
  add(f20, f20.value, 'GrpHdr/MsgId, PmtId/InstrId', refOk ? 'ok' : 'block', refOk ? '' : 'The reference must have 16 characters or fewer, no slash at the start or end, and no "//".');

  for (const f of all('13C')) add(f, f.value, '', 'lost', 'The time indication is not converted. Put it in SttlmTmIndctn or SttlmTmReq by hand.');
  const f23b = get('23B');
  if (f23b.value === 'CRED') add(f23b, 'CRED', '(message type)', 'ok', 'Normal credit transfer. pacs.008 itself says this.');
  else add(f23b, f23b.value, '', 'lost', 'This service level is not converted.');

  const cdtrInstr = [], nextInstr = [], service = [], purpose = [];
  for (const f of all('23E')) {
    const [, code, extra = ''] = f.value.match(/^([A-Z]{4})(?:\/(.+))?$/) ?? [];
    if (['CHQB', 'HOLD', 'PHOB'].includes(code)) {
      cdtrInstr.push(el('InstrForCdtrAgt', [el('Cd', code), el('InstrInf', extra)]));
      add(f, f.value, 'InstrForCdtrAgt');
    } else if (code === 'SDVA' && !extra) { service.push(el('SvcLvl', [el('Cd', code)])); add(f, f.value, 'PmtTpInf/SvcLvl/Cd'); }
    else if (['CORT', 'INTC'].includes(code) && !extra && !purpose.length) { purpose.push(el('CtgyPurp', [el('Cd', code)])); add(f, f.value, 'PmtTpInf/CtgyPurp/Cd'); }
    else add(f, f.value, '', 'lost', 'This instruction code is not converted.');
  }

  // ---- Amounts and charges ----
  const f32 = get('32A');
  const date = readDate(f32.value.slice(0, 6));
  add(f32, f32.value.slice(0, 6), 'IntrBkSttlmDt', date ? 'ok' : 'block', date ? '' : 'The value date is not a real date.');
  const settled = amount(f32, 'IntrBkSttlmAmt', f32.value.slice(6));
  const f33 = get('33B'), f36 = get('36');
  const instructed = f33 && amount(f33, 'InstdAmt');
  let rate = '';
  if (f36) {
    rate = /^\d+,\d*$/.test(f36.value) && f36.value.length <= 12 ? f36.value.replace(/,$/, '').replace(',', '.') : '';
    if (rate.split('.')[1]?.length > 10) rate = '';
    add(f36, f36.value, rate && 'XchgRate', rate ? 'ok' : 'block', rate ? '' : 'The exchange rate is not valid.');
  }
  if (instructed && settled) {
    if (instructed.ccy !== settled.ccy && !f36) add(f33, f33.value, '', 'block', 'Two currencies need an exchange rate in field 36 (rule D75).');
    if (instructed.ccy === settled.ccy && f36) add(f36, f36.value, '', 'block', 'Field 36 is not allowed when both currencies are the same (rule D75).');
  } else if (f36 && !f33) add(f36, f36.value, '', 'block', 'Field 36 is not allowed without field 33B (rule D75).');

  const f71a = get('71A');
  const bearer = CHARGE_BEARER[f71a.value];
  add(f71a, f71a.value, bearer ? 'ChrgBr' : '', bearer ? 'ok' : 'block', bearer ? `${f71a.value} becomes ${bearer}.` : 'Expected OUR, SHA or BEN.');
  const f71f = all('71F'), f71g = get('71G');
  if ((f71f.length || f71g) && !f33) add(f71f[0] ?? f71g, '', '', 'block', 'Charges need field 33B (rule D51).');
  if (f71a.value === 'OUR' && f71f.length) add(f71f[0], f71f[0].value, '', 'block', 'Field 71F is not allowed with OUR (rule E13).');
  if (f71a.value === 'BEN' && !f71f.length) add(f71a, 'BEN', '', 'block', 'BEN needs at least one field 71F (rule E15).');
  if (['SHA', 'BEN'].includes(f71a.value) && f71g) add(f71g, f71g.value, '', 'block', `Field 71G is not allowed with ${f71a.value}.`);
  const charges = f71f.map((f) => {
    const a = amount(f, 'ChrgsInf/Amt');
    if (a) rows.at(-1).status === 'ok' && Object.assign(rows.at(-1), { status: 'review', note: 'MT103 does not say which bank took this charge. The sender is used.' });
    return a && el('ChrgsInf', [a.node('Amt'), bank('Agt', msg.sender)]);
  });
  if (f71g) {
    const a = amount(f71g, 'ChrgsInf/Amt');
    if (a) charges.push(el('ChrgsInf', [a.node('Amt'), bank('Agt', msg.receiver)]));
    if (a && settled && a.ccy !== settled.ccy) add(f71g, f71g.value, '', 'block', 'The currency must be the same as in field 32A (rule C02).');
  }

  // ---- Banks on the settlement side ----
  const cover = [['53', 'InstgRmbrsmntAgt'], ['54', 'InstdRmbrsmntAgt'], ['55', 'ThrdRmbrsmntAgt']]
    .filter(([n]) => get(n)).map(([n, tag]) => ({ n, ...agent(get(n), tag) }));
  const covered = cover.some((c) => c.identified);
  const ownAccount = !covered && cover.find((c) => c.n === '53')?.account;
  if (ownAccount) rows.findLast((r) => r.to.startsWith('InstgRmbrsmntAgtAcct')).to = 'SttlmInf/SttlmAcct';
  rows.push({ tag: '53a–55a', value: covered ? '(reimbursement bank given)' : '(no reimbursement bank)', to: 'SttlmInf/SttlmMtd', status: 'review',
    note: covered ? 'COVE is used. Check that a cover payment exists.' : 'INDA is assumed: the receiver holds the account. MT103 does not say this directly.' });

  // ---- Remittance, instructions, reporting ----
  let remittance = '', endToEnd = 'NOTPROVIDED';
  const f70 = get('70');
  if (f70) {
    remittance = f70.lines.join(' ');
    if (remittance.length > 140) remittance = f70.lines.join('');
    const roc = f70.value.match(/^\/ROC\/([^\n]{1,35}?)(?=\/\/|\n|$)/);
    if (roc) endToEnd = roc[1];
    const fits = remittance.length <= 140;
    add(f70, f70.value, 'RmtInf/Ustrd' + (roc ? ', PmtId/EndToEndId' : ''), fits ? 'ok' : 'block', fits ? '' : `The text has ${remittance.length} characters. The limit is 140.`);
    if (!fits) remittance = remittance.slice(0, 140);
  }
  if (endToEnd === 'NOTPROVIDED') rows.push({ tag: '70', value: '(no /ROC/ reference)', to: 'PmtId/EndToEndId', status: 'ok', note: 'NOTPROVIDED is used.' });

  let previous = null;
  const f72 = get('72');
  if (f72) {
    const items = [];
    for (const line of f72.lines) {
      if (line.startsWith('//') && items.length) items.at(-1).text += ' ' + line.slice(2);
      else {
        const m = line.match(/^\/([A-Z]{1,8})\/(.*)$/);
        items.push({ code: m?.[1] ?? '', text: m ? m[2] : line, raw: line });
      }
    }
    for (const { code, text, raw } of items) {
      if (code === 'INS' && BIC.test(text) && !previous) { previous = bank('PrvsInstgAgt1', text); add(f72, raw, 'PrvsInstgAgt1'); }
      else if (code === 'ACC') {
        cdtrInstr.push(...chunks(text, 140).map((t) => el('InstrForCdtrAgt', [el('InstrInf', t)])));
        add(f72, `/ACC/${text}`, 'InstrForCdtrAgt/InstrInf');
      } else {
        const kept = code && code !== 'REC' ? `/${code}/${text}` : text;
        nextInstr.push(...chunks(kept, 140).map((t) => el('InstrForNxtAgt', [el('InstrInf', t)])));
        add(f72, code ? `/${code}/${text}` : text, 'InstrForNxtAgt/InstrInf', code === 'REC' ? 'ok' : 'review', code === 'REC' ? '' : 'Kept as free text. Check if a dedicated element is better.');
      }
    }
  }

  let reporting = null;
  const f77 = get('77B');
  if (f77) {
    const coded = f77.lines[0].match(/^\/(ORDERRES|BENEFRES)\/([A-Z]{2})(?:\/\/(.*))?$/);
    const m = coded && isCountry(coded[2]) ? coded : null;
    const info = (m ? [m[3] ?? '', ...f77.lines.slice(1).map((l) => l.replace(/^\/\//, ''))] : f77.lines).filter(Boolean);
    reporting = el('RgltryRptg', [
      m && el('DbtCdtRptgInd', m[1] === 'ORDERRES' ? 'DEBT' : 'CRED'),
      el('Dtls', [m && el('Ctry', m[2]), info.flatMap((l) => chunks(l, 35)).map((l) => el('Inf', l))]),
    ]);
    add(f77, f77.value, 'RgltryRptg', m ? 'ok' : 'review', m ? '' : 'No valid /ORDERRES/ or /BENEFRES/ code with a country. Kept as free text.');
  }

  // ---- Assemble in schema order ----
  const doc = el('Document', [el('FIToFICstmrCdtTrf', [
    el('GrpHdr', [
      el('MsgId', f20.value), el('CreDtTm', now.toISOString().slice(0, 19) + '+00:00'), el('NbOfTxs', '1'),
      el('SttlmInf', [el('SttlmMtd', covered ? 'COVE' : 'INDA'), accountNode('SttlmAcct', ownAccount), covered && cover.map((c) => c.nodes)]),
    ]),
    el('CdtTrfTxInf', [
      el('PmtId', [el('InstrId', f20.value), el('EndToEndId', endToEnd), uetrOk && el('UETR', uetr)]),
      el('PmtTpInf', [service, purpose]),
      settled?.node('IntrBkSttlmAmt'), date && el('IntrBkSttlmDt', date), instructed?.node('InstdAmt'), el('XchgRate', rate),
      el('ChrgBr', bearer ?? ''), charges, previous,
      bank('InstgAgt', msg.sender), bank('InstdAgt', msg.receiver),
      agentOr('56', 'IntrmyAgt1'),
      party(get('50'), 'Dbtr'), agentOr('52', 'DbtrAgt', msg.sender),
      agentOr('57', 'CdtrAgt', msg.receiver), party(get('59'), 'Cdtr'),
      cdtrInstr, nextInstr, reporting, el('RmtInf', [el('Ustrd', remittance)]),
    ]),
  ])], { xmlns: NS });

  // ---- Nothing may disappear without a row ----
  const known = new Set(rows.map((r) => r.tag));
  for (const f of msg.fields) {
    if (!known.has(f.tag)) add(f, f.value, '', 'lost', 'This field is not converted.');
    const foreign = f.tag !== '77T' && f.value.match(/[^A-Za-z0-9/\-?:().,'+ \n]/u);
    if (foreign) add(f, foreign[0], '', 'block', 'This character is not in the SWIFT character set for MT103 (set x).');
    if (/^(5\d|7[027])/.test(f.tag) && f.tag !== '77T' && f.lines.some((l) => l.length > 35)) add(f, f.lines.find((l) => l.length > 35), '', 'block', 'The line has more than 35 characters.');
  }
  for (const [tag, value] of Object.entries(msg.header)) {
    if (!['108', '111', '121'].includes(tag)) rows.push({ tag, value, to: '', status: 'lost', note: 'This header field is not converted.' });
  }

  const position = (r) => msg.fields.findIndex((f) => f.tag === r.tag || r.tag.startsWith(f.num + 'a'));
  rows.sort((a, b) => position(a) - position(b));
  return { xml: '<?xml version="1.0" encoding="UTF-8"?>\n' + render(doc), rows };
}
