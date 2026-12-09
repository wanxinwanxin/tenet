// Text utilities shared by the decision extractor and the matcher.
// Pure functions with no Forge dependencies, so they run in unit tests.

// Words that carry no meaning for matching.
const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have he her his i if in into is it its ' +
    'me my no nor not of on or our ours she so than that the their them then there these they this those to too ' +
    'us was we were what when where which while who whom why will with would you your all any each few more most ' +
    'other some such only own same just also very should must shall may might about above after again against ' +
    'below between both during further here how once out over under until up down off via per new use using used ' +
    'make made get got let lets want need needs please able across within without before every each inside two three four five six seven eight nine ten'
  ).split(' ')
);

// Different spellings of the same technical term, mapped to one canonical token.
const ALIASES = {
  k8s: 'kubernetes',
  kube: 'kubernetes',
  postgresql: 'postgres',
  pg: 'postgres',
  psql: 'postgres',
  gql: 'graphql',
  momentjs: 'moment',
  rmq: 'rabbitmq',
  'moment.js': 'moment',
  datefns: 'date-fns',
  js: 'javascript',
  ts: 'typescript',
  elasticache: 'redis',
  oauth2: 'oauth',
  'oauth2.1': 'oauth',
  pans: 'pan',
  cvc: 'cvv',
  cvv2: 'cvv',
  mongo: 'mongodb',
  dynamo: 'dynamodb',
  lambda: 'lambda',
  ff: 'feature-flag',
  flags: 'flag',
  apis: 'api',
  endpoints: 'endpoint',
  logs: 'log',
  logged: 'log',
  logging: 'log',
  deploys: 'deploy',
  deployed: 'deploy',
  deploying: 'deploy',
  deployment: 'deploy',
  deployments: 'deploy',
  releases: 'release',
  released: 'release',
  releasing: 'release',
  shipping: 'ship',
  shipped: 'ship',
  ships: 'ship',
  caching: 'cache',
  cached: 'cache',
  caches: 'cache',
  postgres: 'postgres',
  kubernetes: 'kubernetes',
  jenkins: 'jenkins',
  aws: 'aws',
  ios: 'ios',
  macos: 'macos',
  dns: 'dns',
  tls: 'tls',
  https: 'https',
  sqs: 'sqs',
  sns: 'sns',
  ecs: 'ecs',
  eks: 'eks',
  gcs: 'gcs',
  nats: 'nats',
  'next.js': 'nextjs',
  'node.js': 'nodejs',
  node: 'nodejs',
  prod: 'production',
  'non-prod': 'non-production',
  nonprod: 'non-production',
  diagnoses: 'diagnosis',
  ai: 'llm',
  genai: 'llm',
  'gen-ai': 'llm',
  gpt: 'llm',
  llms: 'llm',
  clickops: 'click-ops',
  'click-op': 'click-ops',
  msk: 'kafka',
  'amazon-mq': 'activemq',
  mongodb: 'mongodb',
  'dynamo-db': 'dynamodb',
  vuejs: 'vue',
  'vue.js': 'vue',
  reactjs: 'react',
  'react.js': 'react',
  angularjs: 'angular',
  db: 'database',
  dbs: 'database',
  databases: 'database',
  'in-house': 'homegrown',
  inhouse: 'homegrown',
  'home-grown': 'homegrown',
  'hand-rolled': 'homegrown',
  bespoke: 'homegrown',
  secrets: 'secret',
  credential: 'secret',
  credentials: 'secret',
  password: 'secret',
  passwords: 'secret',
  backwards: 'backward',
  microservices: 'microservice',
  'micro-service': 'microservice',
  'micro-services': 'microservice',
  'roll-out': 'rollout',
  'log4j-core': 'log4j',
  'log4j-api': 'log4j',
  log4j2: 'log4j',
  'lodash-es': 'lodash',
  'dd-trace': 'dd-trace',
  ddtrace: 'dd-trace',
  'dd-trace-java': 'dd-trace',
  'dd-trace-py': 'dd-trace',
  'ddtrace-py': 'dd-trace',
  'dd-java-agent': 'dd-trace',
  documentdb: 'mongodb',
  mongoose: 'mongodb',
  redpanda: 'kafka',
  confluent: 'kafka',
  kafkajs: 'kafka',
  memorystore: 'redis',
  localforage: 'indexeddb',
  cvc2: 'cvv',
  'credit-card': 'card',
  'e-mail': 'email',
  emails: 'email',
  emailed: 'email',
  'u.s': 'usa',
  'go-live': 'golive',
  envvar: 'environment-variable',
  'env-var': 'environment-variable',
};

// Light stemmer: enough to make "clusters"/"cluster" and "numbers"/"number" meet.
function stem(token) {
  if (token.length <= 3) return token;
  if (/[0-9]/.test(token)) return token;
  if (token.endsWith('ies') && token.length > 4) return token.slice(0, -3) + 'y';
  if (token.endsWith('sses')) return token.slice(0, -2);
  if (token.endsWith('ss') || token.endsWith('us') || token.endsWith('is')) return token;
  if (token.endsWith('s')) return token.slice(0, -1);
  return token;
}

// Lowercase a single raw word and map it to its canonical form.
export function canonical(word) {
  let w = String(word).toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.+#-]+$/gu, '');
  w = w.replace(/\.$/, '');
  if (ALIASES[w]) return ALIASES[w];
  const s = stem(w);
  return ALIASES[s] || s;
}

// Split text into canonical tokens. Keeps tokens like "date-fns", "oauth2.1", "c#", and letters
// outside ASCII ("lógica", "Zürich", "日本語") inside the word.
// Returns [{ token, start, end }] so callers can cut snippets from the original text.
export function tokenizeWithOffsets(text) {
  const out = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}.+#-]*[\p{L}\p{N}+#]|[\p{L}\p{N}]/gu;
  let m;
  const src = String(text || '');
  let prevRaw = '';
  while ((m = re.exec(src))) {
    let token = canonical(m[0]);
    const raw = m[0].toLowerCase();
    // "US" (the country) is not "us" (the pronoun).
    if (m[0] === 'US' || m[0] === 'U.S' || m[0] === 'USA') token = 'usa';
    // REST the API style ("REST endpoint", "RESTful", "rest API"), not "encrypted at rest".
    if (m[0] === 'REST' || raw === 'restful' || (raw === 'rest' && /^\s*(?:apis?|endpoints?|calls?|services?|interfaces?|clients?|routes?)\b/i.test(src.slice(re.lastIndex)))) token = 'rest-api';
    // "our own flag service" / "roll our own" mean homegrown; "its own database" does not.
    if (raw === 'own' && ['our', 'my', 'roll', 'build'].includes(prevRaw)) token = 'homegrown';
    if (token) out.push({ token, start: m.index, end: m.index + m[0].length });
    // Dotted identifiers ("patients.dob") also count as their parts; versions and file names do not.
    if (/^[a-z][a-z_-]+\.[a-z][a-z_]+$/i.test(m[0]) && !ALIASES[raw]) {
      let off = m.index;
      for (const part of m[0].split('.')) {
        const t = canonical(part);
        if (t) out.push({ token: t, start: off, end: off + part.length });
        off += part.length + 1;
      }
    }
    prevRaw = raw;
  }
  return out;
}

export function tokenize(text) {
  return tokenizeWithOffsets(text).map((t) => t.token);
}

// Tokens worth indexing (stopwords removed).
export function contentTokens(text) {
  return tokenize(text).filter((t) => !STOPWORDS.has(t) && t.length > 1);
}

// Is this text in a language other than English? Tenet's rules read English only. Not English:
// - a fair share of letters outside the Latin script ("新しい pipeline は Dagster を使う"), even with
//   English product names in it;
// - Latin-script text with function words of another language and few English ones ("Usaremos
//   Snowflake para todos los informes", "Nous n'utilisons pas Kafka pour les nouveaux services");
// - or with accented letters and few English function words ("No usamos Blueprints para la lógica");
// - or long text with almost no English function words.
// Terse English ("Postgres advisory locks replace Redis clusters") has none of these and stays English.
// The function words below are common in Spanish, French, German, Portuguese, Italian and Dutch and
// not English words (so not "die", "per", "con", "des", "mit", "pour", "com", "dos", "la", "de").
const FOREIGN_FUNCTION_WORDS = new Set(
  (
    'los las para por que nunca todos todas nuestro nuestra nuestros nuestras una ningún ninguna ninguno debe deben ' +
    'les nous avec dans sont jamais aucun aucune une cette ces pas ' +
    'der und nicht kein keine keinen für wir ist sind werden wird niemals eine einen ' +
    'não nós devem uma ' +
    'gli sono della delle nel mai nessun nessuna non ' +
    'het een niet geen voor wij nooit worden'
  ).split(' ')
);
// "no" is a function word in English and in Spanish, Portuguese and Italian alike.
const SHARED_FUNCTION_WORDS = new Set(['no']);
// The strong signals only (another script, another language's function words): safe on one sentence.
export function isForeignSentence(text) {
  const str = String(text || '');
  const letters = str.match(/\p{L}/gu) || [];
  const latinLetters = str.match(/\p{Script=Latin}/gu) || [];
  const other = letters.length - latinLetters.length;
  if (other >= 6 && other / letters.length >= 0.25) return true;
  // Words keep their hyphens and apostrophes: "de-identified" is one English word, not "de".
  const words = str.match(/\p{L}+(?:[-'’]\p{L}+)*/gu) || [];
  if (words.length < 4) return false;
  const lower = words.map((w) => w.toLowerCase());
  const english = lower.filter((w) => STOPWORDS.has(w) && !SHARED_FUNCTION_WORDS.has(w)).length;
  const foreign = lower.filter((w) => FOREIGN_FUNCTION_WORDS.has(w)).length;
  return (foreign >= 2 && foreign > english) || (foreign >= 1 && english === 0);
}

export function isNotEnglish(text) {
  const str = String(text || '');
  if (isForeignSentence(str)) return true;
  if ((str.match(/\p{L}+(?:[-'’]\p{L}+)*/gu) || []).length < 4) return false;
  // Share of English function words, counting inside hyphenated words ("push-to-card").
  const parts = str.match(/\p{L}+/gu) || [];
  const fn = parts.filter((w) => STOPWORDS.has(w.toLowerCase())).length / parts.length;
  const accented = parts.some((w) => /[^a-z]/i.test(w));
  return (parts.length >= 6 && fn < 0.15 && accented) || (parts.length >= 12 && fn < 0.08);
}

export function isStopword(token) {
  return STOPWORDS.has(token);
}

// Split text into sentences (also splits on newlines and semicolons) so co-occurrence
// checks stay local: "log" in one sentence and "card" in another is not a hit.
export function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+|;\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Find a phrase (sequence of canonical tokens) in a token list. Returns start indexes.
export function findPhrase(tokens, phraseTokens) {
  const hits = [];
  if (!phraseTokens.length) return hits;
  outer: for (let i = 0; i + phraseTokens.length <= tokens.length; i++) {
    for (let j = 0; j < phraseTokens.length; j++) {
      if (tokens[i + j].token !== phraseTokens[j]) continue outer;
    }
    hits.push(i);
  }
  return hits;
}

// A short excerpt around [start, end) of text, with the hit wrapped in «» for display.
export function snippet(text, start, end, radius = 48) {
  const src = String(text || '');
  const a = Math.max(0, start - radius);
  const b = Math.min(src.length, end + radius);
  const pre = (a > 0 ? '…' : '') + src.slice(a, start);
  const post = src.slice(end, b) + (b < src.length ? '…' : '');
  return `${pre}«${src.slice(start, end)}»${post}`.replace(/\s+/g, ' ').trim();
}

// Reduce a verb to its stem so "store", "stores", "stored" and "storing" meet.
export function verbStem(word) {
  let w = String(word || '').toLowerCase();
  if (ALIASES_VERB[w]) return ALIASES_VERB[w];
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ied')) w = w.slice(0, -3) + 'y';
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('es')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(w)) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

const ALIASES_VERB = {
  logs: 'log', logged: 'log', logging: 'log', log: 'log', ran: 'run', sent: 'send', built: 'build',
  written: 'write', wrote: 'write', made: 'make', kept: 'keep', spun: 'spin', brought: 'bring', held: 'hold',
  using: 'use', used: 'use', uses: 'use',
};

// Verbs people use for the same act in tickets: "persist", "retain" and "save" all store; "print"
// and "emit" log; "post to Slack" sends; "mirror" and "sync" copy data somewhere else.
const VERB_GROUPS = {
  store: 'store persist save keep retain hold stash insert cache',
  log: 'log print emit dump echo trace println printf',
  send: 'send post email mail share paste forward publish message upload attach notify',
  copy: 'copy replicate mirror sync export transfer backup clone duplicate restore',
  deploy: 'deploy release ship launch rollout promote golive cutover',
};
const VERB_GROUP = new Map();
for (const [group, words] of Object.entries(VERB_GROUPS)) for (const w of words.split(' ')) VERB_GROUP.set(verbStem(w), group);

/** A verb's comparison key: its stem, or its group when it has one ("persisted" → "store"). */
export function verbKey(word) {
  const st = verbStem(word);
  return VERB_GROUP.get(st) || st;
}

export function uniq(arr) {
  return [...new Set(arr.filter(Boolean))];
}
