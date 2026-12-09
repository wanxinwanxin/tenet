// Classes of things decisions name in the abstract ("PHI", "cardholder data", "non-prod
// environments") while work items name a concrete member ("DOB", "card number", "staging").
// Keys and members are written in plain words and canonicalised with the shared tokenizer.

import { tokenize } from './text.js';

const RAW = [
  {
    name: 'PHI',
    keys: ['phi', 'protected health information', 'patient data', 'patient record', 'patient records', 'health data', 'health information', 'clinical data'],
    members: [
      'patient data', 'patient record', 'patient chart', 'patient details', 'patient payload', 'patient name', 'patient names',
      'date of birth', 'dob', 'mrn', 'medical record number', 'diagnosis', 'diagnoses', 'visit reason', 'visit reasons',
      'medication name', 'medication names', 'lab result', 'lab results', 'prescription', 'clinical note', 'clinical notes',
      'visit note', 'visit notes', 'insurance plan', 'insurance member id', 'ssn', 'phone number', 'home address',
    ],
  },
  {
    name: 'personal data',
    keys: ['pii', 'personal data', 'personal information', 'personally identifiable information', 'customer data', 'user data'],
    members: [
      'pii', 'personal data', 'email address', 'phone number', 'mobile number', 'home address', 'postal address', 'street address', 'date of birth', 'dob',
      'ssn', 'social security number', 'national insurance number', 'passport number', 'driver license number', 'ip address', 'full name', 'first name',
      'last name', 'surname', 'precise location', 'gps coordinates', 'geolocation',
    ],
  },
  {
    // Location is personal data too, and decisions often name it on its own ("raw user location data").
    name: 'location data',
    keys: ['location', 'location data', 'user location', 'geolocation', 'geolocation data', 'precise location', 'location history', 'gps data', 'geodata'],
    members: ['gps', 'gps coordinates', 'coordinates', 'geolocation', 'latitude', 'longitude', 'lat/long', 'lat/lng', 'precise location', 'location history', 'location pings', 'geohash'],
  },
  {
    name: 'cardholder data',
    keys: ['cardholder', 'cardholder data', 'card data', 'payment card data', 'chd', 'card details', 'card information', 'card info', 'account data'],
    members: [
      'card number', 'card numbers', 'credit card number', 'debit card number', 'cc number', 'pan', 'cvv', 'cvc', 'cvv2', 'card verification', 'security code',
      'card payload', 'card details', 'card expiry', 'expiry date', 'track data', 'track 2', 'magstripe', 'pin block', 'primary account number', 'full card',
    ],
  },
  {
    name: 'card numbers',
    keys: ['card number', 'card numbers', 'pan', 'pans', 'primary account number', 'full card number', 'raw card number'],
    members: ['card number', 'credit card number', 'debit card number', 'cc number', 'pan', 'primary account number', 'full card number', 'card no'],
  },
  {
    name: 'sensitive authentication data',
    keys: ['sensitive authentication data', 'sad', 'cvv', 'card verification code', 'security code'],
    members: ['cvv', 'cvc', 'cvv2', 'security code', 'card verification', 'track data', 'track 2', 'magstripe', 'pin block'],
  },
  {
    name: 'secrets',
    keys: ['secret', 'secrets', 'credential', 'credentials', 'api key', 'api keys', 'private key', 'private keys', 'key and token', 'token and key'],
    members: [
      'api key', 'password', 'passphrase', 'private key', 'access key', 'access token', 'refresh token', 'bearer token', 'client secret', 'signing key',
      'signing secret', 'webhook secret', 'secret key', 'live key', 'connection string', 'service account key', 'ssh key', 'client certificate', 'client cert',
      'p12', 'pfx', 'keystore', 'pem', 'auth token', 'oauth token', 'db password', 'database password',
    ],
  },
  {
    name: 'tokens',
    keys: ['token', 'tokens', 'access token', 'access tokens', 'refresh token', 'refresh tokens', 'auth token', 'auth tokens', 'session token', 'session tokens'],
    members: ['access token', 'refresh token', 'jwt', 'bearer token', 'id token', 'session token', 'auth token', 'oauth token'],
  },
  {
    name: 'cardholder data environment',
    keys: ['cde', 'cardholder data environment', 'card data environment', 'pci scope', 'pci environment'],
    members: ['cde', 'cardholder', 'card', 'pan', 'card-vault', 'token vault', 'tokenization', 'tokenisation', 'issuing', 'authorization', 'authorisation', 'payment'],
  },
  {
    name: 'browser storage',
    keys: ['browser storage', 'local storage', 'localstorage', 'web storage', 'client-side storage'],
    members: ['localstorage', 'local storage', 'sessionstorage', 'session storage', 'indexeddb', 'localforage', 'web storage', 'document.cookie'],
  },
  {
    name: 'logs',
    keys: ['log', 'logs', 'log file', 'application log', 'application logs', 'logging'],
    members: ['log', 'logger', 'stdout', 'stderr', 'console', 'splunk', 'datadog', 'sentry', 'cloudwatch', 'kibana', 'elk', 'loki', 'papertrail', 'logstash', 'breadcrumb', 'crash report', 'error report', 'trace', 'span'],
  },
  {
    name: 'chat and tickets',
    keys: ['slack', 'chat', 'channel', 'channels', 'ticket', 'tickets'],
    members: ['slack', 'teams', 'channel', 'jira', 'confluence', 'ticket', 'comment', 'chat', 'email', 'dm'],
  },
  {
    name: 'source code',
    keys: ['source code', 'repository', 'repositories', 'repo', 'repos', 'git', 'codebase', 'source code repository', 'source code repositories', 'git repository'],
    members: [
      'source', 'code', 'repo', 'repository', 'git', 'commit', 'config file', 'yml', 'yaml', 'properties', 'dockerfile', 'docker-compose', 'helm', 'terraform',
      'tfvars', 'env file', 'dotenv', 'fixture', 'workflow', 'pipeline', 'github action', 'ci', 'application.properties', 'appsettings', 'json config',
    ],
  },
  {
    name: 'floating point',
    keys: ['floating point', 'float', 'double', 'floats', 'doubles'],
    members: ['float', 'double', 'floating point', 'parsefloat', 'float64', 'float32', 'real column', 'number type'],
  },
  {
    name: 'public access',
    keys: ['public', 'publicly accessible', 'public access'],
    members: ['public', 'allusers', 'allauthenticatedusers', 'world-readable', 'public-read', 'anonymous access', 'publicly'],
  },
  {
    name: 'Kafka',
    keys: ['kafka', 'kafka cluster', 'kafka broker', 'managed kafka', 'managed kafka service', 'self-managed broker', 'self-managed brokers'],
    members: ['kafka', 'msk', 'confluent', 'redpanda', 'kafka connect', 'strimzi', 'aiven kafka', 'event hubs kafka'],
  },
  {
    name: 'MongoDB',
    keys: ['mongodb', 'mongo'],
    members: ['mongodb', 'documentdb', 'atlas cluster', 'mongodb atlas', 'cosmos mongo', 'mongoose'],
  },
  {
    name: 'Redis',
    keys: ['redis', 'redis cluster', 'redis clusters'],
    members: ['redis', 'elasticache', 'memorystore', 'keydb', 'upstash', 'azure cache'],
  },
  {
    name: 'jQuery',
    keys: ['jquery'],
    members: ['jquery', 'jquery ui', 'select2', 'jquery plugin', 'jquery.ajax', 'datatables'],
  },
  {
    name: 'Lodash',
    keys: ['lodash'],
    members: ['lodash', 'lodash.debounce', 'lodash.throttle', 'lodash.get', 'lodash.merge', 'underscore'],
  },
  {
    name: 'Moment.js',
    keys: ['moment'],
    members: ['moment', 'moment-timezone'],
  },
  {
    name: 'Datadog tracing',
    keys: ['dd-trace', 'datadog tracing', 'datadog trace', 'datadog tracing library', 'datadog apm'],
    members: ['dd-trace', 'datadog agent', 'datadog java agent', 'datadog apm', 'dd agent'],
  },
  {
    name: 'non-production environments',
    keys: ['non-prod', 'non-production', 'nonprod', 'lower environment', 'lower environments', 'test environment', 'test environments'],
    members: ['staging', 'qa', 'dev', 'development', 'uat', 'sandbox', 'load-test', 'preprod', 'pre-production', 'demo environment', 'test environment'],
  },
  {
    name: 'schema changes',
    keys: ['schema', 'schema change', 'schema changes', 'database schema', 'migration', 'migrations', 'database migration', 'database migrations', 'schema migration', 'schema migrations', 'db migration', 'db migrations', 'ddl', 'ddl change', 'ddl changes'],
    members: ['schema', 'column', 'columns', 'migration', 'migrations', 'rename', 'drop', 'alter'],
  },
  {
    name: 'payment providers',
    keys: ['psp', 'psps', 'acquirer', 'acquirers', 'payment service provider', 'payment service providers', 'payment processor', 'payment processors', 'payment gateway', 'payment gateways', 'acquirer or psp', 'psp or acquirer'],
    members: ['stripe', 'adyen', 'braintree', 'checkout.com', 'worldpay', 'paypal', 'cybersource', 'authorize.net', 'nuvei', 'mollie', 'square', 'global payments', 'fiserv', 'elavon', 'rapyd', 'dlocal', 'acquirer', 'psp'],
  },
  {
    name: 'datastores',
    keys: ['datastore', 'datastores', 'data store', 'data stores', 'database technology', 'database technologies'],
    members: ['postgres', 'mysql', 'mariadb', 'mongodb', 'dynamodb', 'cassandra', 'cosmosdb', 'firestore', 'couchdb', 'cockroachdb', 'redis', 'memcached', 'valkey', 'elasticsearch', 'opensearch', 'snowflake', 'bigquery', 'clickhouse'],
  },
  {
    name: 'hosts',
    keys: ['host', 'hosts', 'individual host', 'individual hosts', 'server', 'servers', 'individual server', 'individual servers', 'vm', 'vms'],
    // Single words only: a context phrase is matched word by word, so "jump box" would match any "box".
    members: ['host', 'server', 'bastion', 'vm', 'ec2', 'droplet', 'jumpbox'],
  },
  {
    name: 'analytics SDKs',
    keys: ['analytics', 'analytics sdk', 'analytics sdks', 'analytics tool', 'analytics tools', 'analytics service', 'analytics provider', 'product analytics', 'web analytics', 'tracking sdk', 'tracking sdks', 'session replay'],
    // Single words, so they can stand as context ("to third-party analytics SDKs" ↔ "to Mixpanel").
    members: ['mixpanel', 'amplitude', 'posthog', 'hotjar', 'fullstory', 'pendo', 'matomo', 'kissmetrics', 'snowplow', 'rudderstack', 'logrocket', 'smartlook', 'ga4'],
  },
  {
    name: 'manual changes',
    keys: ['click-ops', 'clickops', 'manual change', 'manual changes'],
    members: ['click-ops', 'clickops', 'by hand', 'manually', 'manual change', 'aws console', 'in the console'],
  },
];

const key = (s) => tokenize(s).join(' ');

// The class's other names are members too ("PHI" ↔ "protected health information", "health data" ↔
// "clinical data"): every name of two or more words, and a one-word name only when it is the initials
// of another name ("PHI", "PII"). Other one-word names ("location", "analytics") are too broad to
// stand for the class in work items.
function namesAsMembers(keys) {
  const long = keys.filter((k) => k.includes(' '));
  const initials = new Set(long.map((k) => k.split(/[\s-]+/).map((w) => w[0]).join('')));
  return keys.filter((k) => k.includes(' ') || initials.has(k));
}

export const CLASSES = RAW.map((c) => ({
  name: c.name,
  keys: new Set(c.keys.map(key)),
  members: [...new Set([...c.members.map(key), ...namesAsMembers(c.keys.map(key))])].map((m) => m.split(' ')),
}));

/** The class whose abstract name is exactly this phrase (canonical anchors), if any. */
export function classFor(anchors) {
  const k = anchors.join(' ');
  if (!k) return null;
  return CLASSES.find((c) => c.keys.has(k)) || null;
}

/** The class named inside a longer phrase ("third-party analytics SDKs" → analytics SDKs), if any. */
export function classWithin(anchors) {
  for (let len = Math.min(3, anchors.length); len >= 1; len--) {
    for (let i = 0; i + len <= anchors.length; i++) {
      const c = classFor(anchors.slice(i, i + len));
      if (c) return c;
    }
  }
  return null;
}

/** Concrete member phrases for a class name, e.g. PHI → [["date","of","birth"], ["dob"], …]. */
export function membersFor(anchors) {
  const c = classFor(anchors);
  return c ? c.members.filter((m) => m.join(' ') !== anchors.join(' ')) : [];
}

/**
 * Alternatives for a term whose anchors CONTAIN a class name ("public GCS buckets" contains no
 * class, "Kafka brokers" contains Kafka): each member replaces the class words, the rest stays.
 * Returns { alts, className } or null. Short terms only, so long labels do not over-match.
 */
export function expandWithin(anchors) {
  if (!anchors.length || anchors.length > 4) return null;
  for (let len = Math.min(3, anchors.length); len >= 1; len--) {
    for (let i = 0; i + len <= anchors.length; i++) {
      const sub = anchors.slice(i, i + len);
      const c = classFor(sub);
      if (!c) continue;
      const rest = [...anchors.slice(0, i), ...anchors.slice(i + len)];
      const alts = c.members.map((m) => [...new Set([...rest, ...m])]).filter((alt) => alt.join(' ') !== anchors.join(' '));
      return { alts, className: c.name };
    }
  }
  return null;
}
