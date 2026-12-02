// Technology families: if a team standardised on one member ("We standardise on Postgres"),
// work that brings in another member of the same family ("store events in MongoDB") is flagged.
// Members are canonical tokens (see text.js), or space-separated token sequences.

export const FAMILIES = [
  { name: 'relational databases', members: ['postgres', 'mysql', 'mariadb', 'sql server', 'mssql', 'oracle', 'aurora', 'cockroachdb', 'sqlite'] },
  { name: 'document and NoSQL databases', members: ['mongodb', 'dynamodb', 'couchdb', 'couchbase', 'cassandra', 'firestore', 'firebase', 'cosmosdb', 'scylladb'] },
  { name: 'databases', members: ['postgres', 'mysql', 'mariadb', 'mongodb', 'dynamodb', 'cassandra', 'cosmosdb', 'firestore', 'firebase', 'couchdb', 'cockroachdb'] },
  { name: 'caches', members: ['redis', 'memcached', 'valkey', 'hazelcast', 'dragonfly'] },
  { name: 'queues and event streams', members: ['kafka', 'rabbitmq', 'sqs', 'sns', 'kinesis', 'pulsar', 'nats', 'activemq', 'pubsub', 'eventbridge', 'service bus'] },
  { name: 'frontend frameworks', members: ['react', 'vue', 'angular', 'svelte', 'ember'] },
  { name: 'mobile frameworks', members: ['react native', 'flutter', 'xamarin', 'ionic', 'kotlin multiplatform'] },
  { name: 'date libraries', members: ['moment', 'date-fns', 'dayjs', 'luxon'] },
  { name: 'CI systems', members: ['jenkins', 'github actions', 'gitlab ci', 'circleci', 'travis', 'buildkite', 'teamcity', 'bamboo'] },
  { name: 'infrastructure as code', members: ['terraform', 'pulumi', 'cloudformation', 'cdk', 'opentofu'] },
  { name: 'feature flag services', members: ['launchdarkly', 'unleash', 'flagsmith', 'configcat', 'flagpole'] },
  { name: 'observability tools', members: ['datadog', 'new relic', 'splunk', 'honeycomb', 'dynatrace', 'sumo logic', 'grafana'] },
  { name: 'API styles', members: ['graphql', 'grpc', 'soap', 'trpc', 'rest-api'] },
  { name: 'container platforms', members: ['kubernetes', 'ecs', 'nomad', 'docker swarm', 'cloud run', 'fargate'] },
  { name: 'search engines', members: ['elasticsearch', 'opensearch', 'solr', 'algolia', 'typesense', 'meilisearch'] },
  { name: 'messaging and SMS providers', members: ['twilio', 'vonage', 'messagebird', 'sinch', 'plivo'] },
  { name: 'email providers', members: ['sendgrid', 'ses', 'mailgun', 'postmark', 'mailchimp'] },
  { name: 'cloud providers', members: ['aws', 'gcp', 'azure'] },
  { name: 'payment gateways', members: ['stripe', 'adyen', 'braintree', 'checkout.com', 'worldpay', 'paypal', 'cybersource', 'authorize.net', 'nuvei', 'mollie', 'square', 'global payments', 'fiserv', 'elavon', 'rapyd', 'dlocal'] },
  { name: 'payment rails', members: ['ach', 'rtp', 'sepa', 'sepa instant', 'push-to-card', 'fedwire', 'fednow', 'bacs', 'faster payments', 'chaps', 'paypal', 'venmo', 'zelle', 'pix', 'interac'] },
  { name: 'secret stores', members: ['vault', 'secrets manager', 'secret manager', 'parameter store', 'doppler', '1password', 'key vault'] },
  { name: 'password hashing', members: ['argon2', 'argon2id', 'bcrypt', 'scrypt', 'pbkdf2', 'md5', 'sha1', 'sha-1', 'sha256', 'sha-256', 'sha512'] },
  { name: 'file transfer channels', members: ['sftp', 'ftp', 'ftps', 'email', 'slack', 's3', 'http', 'shared drive', 'google drive', 'dropbox', 'usb', 'teams', 'box', 'as2', 'onedrive', 'sharepoint', 'wetransfer'] },
  { name: 'workflow engines', members: ['temporal', 'cadence', 'step functions', 'airflow', 'cron', 'quartz', 'celery beat', 'argo workflows', 'conductor'] },
  { name: 'tracing libraries', members: ['opentelemetry', 'otel', 'dd-trace', 'jaeger client', 'zipkin', 'new relic agent', 'elastic apm'] },
  { name: 'logging libraries', members: ['logback', 'slf4j', 'log4j', 'java.util.logging', 'tinylog'] },
  { name: 'HTTP clients', members: ['axios', 'fetch', 'superagent', 'got', 'ky', 'request', 'jquery'] },
  { name: 'state management', members: ['redux', 'mobx', 'zustand', 'recoil', 'jotai', 'xstate', 'vuex', 'pinia'] },
  { name: 'utility libraries', members: ['lodash', 'underscore', 'ramda'] },
];

import { tokenize } from './text.js';

// Members in canonical token form ("GitHub Actions" → "github action").
const CANON = FAMILIES.map((f) => ({ name: f.name, members: f.members.map((m) => tokenize(m).join(' ')) }));

/**
 * For a preferred thing that is exactly one family member, the other members of its families.
 * @param {string[]} anchors canonical tokens of the preferred term
 * @returns {{ family: string, member: string, anchors: string[] }[]}
 */
export function alternativesFor(anchors) {
  const key = anchors.join(' ');
  if (!key) return [];
  const out = [];
  const seen = new Set([key]);
  for (const f of CANON) {
    if (!f.members.includes(key)) continue;
    for (const m of f.members) {
      if (seen.has(m)) continue;
      seen.add(m);
      out.push({ family: f.name, member: m, anchors: m.split(' ') });
    }
  }
  return out;
}

/** Families shared by two token sets: [{ family, a (decision side), b (work side) }]. */
export function sharedFamilies(decisionTokens, workTokens) {
  const has = (set, member) => member.split(' ').every((t) => set.has(t));
  const out = [];
  for (const f of CANON) {
    const a = f.members.find((m) => has(decisionTokens, m));
    if (!a) continue;
    const b = f.members.find((m) => m !== a && has(workTokens, m));
    if (b) out.push({ family: f.name, a, b });
  }
  return out;
}
