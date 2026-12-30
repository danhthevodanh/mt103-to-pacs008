// The address rule: since 14 November 2026 a CBPR+ postal address needs a town and a country
// in their own elements. Free text alone is not accepted.

const CODES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF ' +
  'GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW ' +
  'KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL ' +
  'NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST ' +
  'SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ');
const COUNTRY = new Set(CODES);
export const isCountry = (code) => COUNTRY.has(code);

const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const NAMES = new Map([
  ...CODES.map((c) => [regions.of(c).toUpperCase(), c]),
  ['USA', 'US'], ['UNITED STATES OF AMERICA', 'US'], ['UK', 'GB'], ['ENGLAND', 'GB'], ['VIET NAM', 'VN'],
  ['HONG KONG', 'HK'], ['TURKEY', 'TR'], ['CZECH REPUBLIC', 'CZ'], ['UAE', 'AE'], ['KOREA', 'KR'], ['CHINA', 'CN'],
]);
const NAMES_LONGEST_FIRST = [...NAMES.keys()].sort((a, b) => b.length - a.length);

/** Lines "3/CC/TOWN" of 50F and 59F. A second 3/ line continues the town name. */
export function readTownAndCountry(threeLines) {
  if (!threeLines.length) return { problem: 'There is no 3/ line, so town and country are missing.' };
  const [, country, first = ''] = threeLines[0].match(/^([^/]*)(?:\/(.*))?$/);
  const town = [first, ...threeLines.slice(1)].join(' ').trim();
  if (!isCountry(country)) return { problem: `"${country}" is not an ISO country code.` };
  if (!town) return { problem: 'The 3/ line has a country but no town.' };
  if (town.length > 35) return { problem: `The town name has ${town.length} characters. The limit is 35.` };
  return { country, town };
}

function wrap(text, width) {
  const out = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (word.length > width) return null;
    if (out.length && (out.at(-1) + ' ' + word).length <= width) out[out.length - 1] += ' ' + word;
    else out.push(word);
  }
  return out;
}

/**
 * Proposes a 50F/59F version of a free-text party. A person must confirm it: "GEORGIA" can be a
 * country or a US state. Returns null when the text does not clearly end with a country name.
 */
export function suggestStructured(field, { account, name, address }) {
  if (field.num === '50' && !account) return null; // 50F cannot exist without a party identifier
  const rest = address.map((l) => l.toUpperCase().trim()).filter(Boolean);
  if (!name || !rest.length) return null;

  const last = rest.pop();
  // Two-letter codes are ignored on purpose: "WILMINGTON DE" is not in Germany.
  const found = NAMES_LONGEST_FIRST.find((n) => last === n || last.endsWith(' ' + n) || last.endsWith(',' + n));
  if (!found) return null;
  const beforeCountry = last.slice(0, -found.length).replace(/[\s,]+$/, '') || rest.pop() || found;

  const parts = beforeCountry.split(',').map((s) => s.trim()).filter(Boolean);
  const words = (parts.pop() ?? '').split(/\s+/);
  const town = words.filter((w) => !/\d/.test(w)).join(' ');
  const postcode = words.filter((w) => /\d/.test(w)).join(' ');
  const threeLine = `${NAMES.get(found)}/${town}`;
  if (!town || threeLine.length > 33) return null;

  const nameLines = wrap(name, 33);
  const streetLines = wrap([...rest, ...parts, postcode].filter(Boolean).join(', '), 33);
  if (!nameLines || !streetLines || nameLines.length + streetLines.length + 1 > 4) return null;
  return [
    `:${field.num}F:${account ? '/' + account : `1/${nameLines.shift()}`}`,
    ...nameLines.map((l) => '1/' + l),
    ...streetLines.map((l) => '2/' + l),
    '3/' + threeLine,
  ].join('\n');
}
