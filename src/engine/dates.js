// Date parsing for decision text ("from Dec 18 to Jan 5", "until 2027-01-05", "review by March 2027").
// Pure functions; all dates are handled as UTC calendar days in ISO form (YYYY-MM-DD).

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11,
};

export function toISODate(d) {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toISODate(d);
}

function iso(y, m, day) {
  const d = new Date(Date.UTC(y, m, day));
  if (d.getUTCMonth() !== m) return null; // e.g. Feb 31
  return toISODate(d);
}

const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

// Find every date mentioned in text. Years are inferred from `refISO` when missing:
// a month/day without a year is placed in the year that keeps it closest after refISO - 60 days.
export function findDates(text, refISO = toISODate(new Date())) {
  const src = String(text || '');
  const ref = new Date(`${refISO}T00:00:00Z`);
  const found = [];
  // yearGiven: the year was written, not inferred.
  const push = (index, length, value, yearGiven = true) => {
    if (value) found.push({ index, length, value, yearGiven });
  };
  let m;
  const isoRe = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  while ((m = isoRe.exec(src))) push(m.index, m[0].length, iso(+m[1], +m[2] - 1, +m[3]));

  const inferYear = (month, day) => {
    const base = ref.getUTCFullYear();
    const floor = new Date(ref);
    floor.setUTCDate(floor.getUTCDate() - 60);
    for (const y of [base - 1, base, base + 1]) {
      const d = new Date(Date.UTC(y, month, day));
      if (d >= floor) return y;
    }
    return base + 1;
  };

  // "Dec 18, 2026" / "December 18" / "Dec 18th"
  const mdRe = new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?\\b`, 'gi');
  while ((m = mdRe.exec(src))) {
    const key = m[1].toLowerCase();
    const month = MONTHS[key] ?? MONTHS[key.slice(0, 3)];
    const day = +m[2];
    const year = m[3] ? +m[3] : inferYear(month, day);
    push(m.index, m[0].length, iso(year, month, day), !!m[3]);
  }
  // "18 Dec 2026" / "18 December"
  const dmRe = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\.?(?:,?\\s+(20\\d{2}))?\\b`, 'gi');
  while ((m = dmRe.exec(src))) {
    const key = m[2].toLowerCase();
    const month = MONTHS[key] ?? MONTHS[key.slice(0, 3)];
    const day = +m[1];
    const year = m[3] ? +m[3] : inferYear(month, day);
    push(m.index, m[0].length, iso(year, month, day), !!m[3]);
  }
  // "March 2027" (month + year, no day) → first of month
  const myRe = new RegExp(`\\b${MONTH_RE}\\.?\\s+(20\\d{2})\\b`, 'gi');
  while ((m = myRe.exec(src))) {
    const key = m[1].toLowerCase();
    const month = MONTHS[key] ?? MONTHS[key.slice(0, 3)];
    const overlaps = found.some((f) => m.index >= f.index && m.index < f.index + f.length);
    if (!overlaps) push(m.index, m[0].length, iso(+m[2], month, 1));
  }
  // "Q2" / "Q1 2027" / "Q3'27" → first day of the quarter
  const qRe = /\bQ([1-4])(?:\s+(20\d{2})|['’](\d{2}))?\b/g;
  while ((m = qRe.exec(src))) {
    const month = (+m[1] - 1) * 3;
    const year = m[2] ? +m[2] : m[3] ? 2000 + +m[3] : inferYear(month, 1);
    push(m.index, m[0].length, iso(year, month, 1), !!(m[2] || m[3]));
  }
  // Remove duplicates that overlap (keep the longest match at a position).
  found.sort((a, b) => a.index - b.index || b.length - a.length);
  const out = [];
  for (const f of found) {
    const last = out[out.length - 1];
    if (last && f.index < last.index + last.length) continue;
    out.push(f);
  }
  return out;
}

// Extract a time window from text such as "from Dec 18 to Jan 5", "between X and Y",
// "until Y" / "through Y" / "before Y". Returns { from, until } (either may be null) or null.
export function findWindow(text, refISO) {
  const dates = findDates(text, refISO);
  if (!dates.length) return null;
  const src = String(text || '').toLowerCase();
  if (dates.length >= 2) {
    // Prefer two dates joined as a range ("from Nov 20 to Jan 6", "Dec 18 – Jan 5") over a date that
    // only says when the decision was made ("Eng leads 2026-11-04, peak freeze: … from … to …").
    let pair = [dates[0], dates[1]];
    for (let i = 0; i + 1 < dates.length; i++) {
      const between = src.slice(dates[i].index, dates[i + 1].index).replace(/^\S+(?:\s+\d{1,2}(?:st|nd|rd|th)?)?(?:,?\s+\d{4})?/, '');
      if (/^\s*(?:-|–|—|to|through|thru|until|till|and)\s*$/i.test(between) || /^\s*(?:-|–|—|to|through|thru|until|till)\b/i.test(between)) {
        pair = [dates[i], dates[i + 1]];
        break;
      }
    }
    let [a, b] = [pair[0].value, pair[1].value];
    if (b < a && !pair[1].yearGiven) {
      // "Dec 18 to Jan 5" without years: roll the end date into the next year.
      const by = +b.slice(0, 4) + 1;
      b = `${by}${b.slice(4)}`;
    } else if (b < a) {
      // "from 5 January 2027 to 14 December 2026": both years written, end first. Read it the right
      // way round and say so, rather than an 11-month freeze.
      return { from: b, until: a, reversed: true };
    }
    return { from: a, until: b };
  }
  const d = dates[0];
  const before = src.slice(Math.max(0, d.index - 24), d.index);
  if (/(until|till|through|thru|before|by|ends?|ending)\s*$/.test(before.trim() + ' ') || /(until|till|through|thru|before|by)\s+$/.test(before)) {
    return { from: null, until: d.value };
  }
  if (/(from|after|starting|since|as of|effective)\s+$/.test(before)) {
    return { from: d.value, until: null };
  }
  return { from: d.value, until: null };
}

export function inWindow(dayISO, window) {
  if (!dayISO || !window) return false;
  if (window.from && dayISO < window.from) return false;
  if (window.until && dayISO > window.until) return false;
  return true;
}
