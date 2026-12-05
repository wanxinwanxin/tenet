// Cloud regions, cities and jurisdictions, so a data-residency decision ("EU cardholder data stays
// in eu-west-1", "customer PII must not leave the EU") can be checked against work that names a
// region in any of the ways people write it: "us-east-1", "Frankfurt", "the US multi-region".

import { tokenize } from './text.js';

// Geo groups: eu (EU/EEA), uk, ch (Switzerland), us, ca, apac, sa, me, af.
const REGION_LIST = {
  eu: [
    'eu-west-1', 'eu-west-3', 'eu-central-1', 'eu-north-1', 'eu-south-1', 'eu-south-2', 'europe-west1', 'europe-west3', 'europe-west4',
    'europe-west8', 'europe-west9', 'europe-west10', 'europe-west12', 'europe-north1', 'europe-southwest1', 'europe-central2', 'westeurope',
    'northeurope', 'germanywestcentral', 'francecentral', 'swedencentral', 'italynorth', 'polandcentral', 'spaincentral',
    'ireland', 'dublin', 'frankfurt', 'paris', 'stockholm', 'milan', 'belgium', 'netherlands', 'amsterdam', 'eemshaven', 'st. ghislain',
    'finland', 'hamina', 'madrid', 'warsaw', 'germany', 'france', 'spain', 'italy', 'sweden',
  ],
  uk: ['eu-west-2', 'europe-west2', 'uksouth', 'ukwest', 'london', 'cardiff'],
  ch: ['eu-central-2', 'europe-west6', 'switzerlandnorth', 'zurich'],
  us: [
    'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'us-gov-west-1', 'us-gov-east-1', 'us-central1', 'us-east1', 'us-east4', 'us-east5',
    'us-south1', 'us-west1', 'us-west2', 'us-west3', 'us-west4', 'eastus', 'eastus2', 'westus', 'westus2', 'westus3', 'centralus', 'northcentralus',
    'southcentralus', 'virginia', 'ohio', 'oregon', 'iowa', 'california', 'texas', 'usa', 'america',
  ],
  ca: ['ca-central-1', 'ca-west-1', 'northamerica-northeast1', 'northamerica-northeast2', 'canadacentral', 'canadaeast', 'montreal', 'toronto', 'canada'],
  apac: [
    'ap-southeast-1', 'ap-southeast-2', 'ap-southeast-3', 'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3', 'ap-south-1', 'ap-east-1',
    'asia-east1', 'asia-east2', 'asia-northeast1', 'asia-northeast3', 'asia-south1', 'asia-southeast1', 'asia-southeast2', 'australia-southeast1',
    'southeastasia', 'eastasia', 'japaneast', 'australiaeast', 'centralindia', 'singapore', 'tokyo', 'sydney', 'mumbai', 'seoul', 'hong kong',
    'jakarta', 'osaka', 'apac', 'asia', 'australia', 'japan', 'india',
  ],
  sa: ['sa-east-1', 'southamerica-east1', 'brazilsouth', 'sao paulo', 'brazil'],
  me: ['me-central-1', 'me-south-1', 'uaenorth', 'bahrain', 'uae'],
};

// Words for a whole jurisdiction ("the EU", "US regions").
const GEO_NAMES = {
  eu: ['eu', 'europe', 'european union', 'eea', 'emea'],
  uk: ['uk', 'united kingdom', 'britain', 'great britain'],
  us: ['usa', 'united states', 'north america'],
  apac: ['apac', 'asia', 'asia pacific'],
  ca: ['canada'],
  ch: ['switzerland', 'swiss'],
};

const key = (s) => tokenize(s).join(' ');
const NAMED_FOR = /^(eu|uk|us|usa|emea|apac|eea)-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const NAMED_GEO = { eu: 'eu', eea: 'eu', emea: 'eu', uk: 'uk', us: 'us', usa: 'us', apac: 'apac' };
const REGION = new Map(); // canonical phrase → geo
for (const [geo, list] of Object.entries(REGION_LIST)) for (const r of list) REGION.set(key(r), geo);
const GEO = new Map();
for (const [geo, list] of Object.entries(GEO_NAMES)) for (const n of list) GEO.set(key(n), geo);

/** "europe" counts as the EU for residency purposes; the UK and Switzerland are their own. */
export function geoOfPhrase(phrase) {
  const k = key(phrase);
  return REGION.get(k) || GEO.get(k) || null;
}

/**
 * Regions and jurisdictions named in a token list, with their positions.
 * @param {{token: string}[]} toks
 * @returns {{ phrase: string, geo: string, kind: 'region'|'geo', index: number, length: number }[]}
 */
export function findPlaces(toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    for (const len of [3, 2, 1]) {
      if (i + len > toks.length) continue;
      const phrase = toks.slice(i, i + len).map((t) => t.token).join(' ');
      const region = REGION.get(phrase);
      const geo = region ? null : GEO.get(phrase);
      if (region || geo) {
        out.push({ phrase, geo: region || geo, kind: region ? 'region' : 'geo', index: i, length: len });
        i += len - 1;
        break;
      }
      // A resource named for its jurisdiction: "eu-user-profiles" bucket, "us-payments-db".
      const pre = len === 1 ? NAMED_FOR.exec(toks[i].token) : null;
      if (pre) {
        out.push({ phrase: GEO.has(pre[1]) ? pre[1] : NAMED_GEO[pre[1]] === 'us' ? 'usa' : pre[1], geo: NAMED_GEO[pre[1]], kind: 'geo', index: i, length: 1, named: true });
        break;
      }
    }
  }
  return out;
}

/** US federal bank holidays for a year (ISO dates), as observed. */
export function usBankHolidays(year) {
  const d = (m, day) => new Date(Date.UTC(year, m, day));
  const nth = (m, weekday, n) => {
    const first = d(m, 1);
    const offset = (weekday - first.getUTCDay() + 7) % 7;
    return d(m, 1 + offset + 7 * (n - 1));
  };
  const last = (m, weekday) => {
    const end = d(m + 1, 0);
    return d(m, end.getUTCDate() - ((end.getUTCDay() - weekday + 7) % 7));
  };
  const observed = (x) => (x.getUTCDay() === 6 ? new Date(x.getTime() - 86400000) : x.getUTCDay() === 0 ? new Date(x.getTime() + 86400000) : x);
  return [
    observed(d(0, 1)), nth(0, 1, 3), nth(1, 1, 3), last(4, 1), observed(d(5, 19)), observed(d(6, 4)), nth(8, 1, 1), nth(9, 1, 2),
    observed(d(10, 11)), nth(10, 4, 4), observed(d(11, 25)),
  ].map((x) => x.toISOString().slice(0, 10));
}

/** Is this ISO date the last business day before a US bank holiday? */
export function isBusinessDayBeforeUsHoliday(iso) {
  const day = new Date(`${iso}T00:00:00Z`);
  if ([0, 6].includes(day.getUTCDay())) return false;
  const holidays = new Set([...usBankHolidays(day.getUTCFullYear()), ...usBankHolidays(day.getUTCFullYear() + 1)]);
  let next = new Date(day.getTime() + 86400000);
  while ([0, 6].includes(next.getUTCDay())) next = new Date(next.getTime() + 86400000);
  return holidays.has(next.toISOString().slice(0, 10));
}
