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
  { name: 'API styles', members: ['graphql', 'grpc', 'soap', 'trpc'] },
  { name: 'container platforms', members: ['kubernetes', 'ecs', 'nomad', 'docker swarm', 'cloud run', 'fargate'] },
  { name: 'search engines', members: ['elasticsearch', 'opensearch', 'solr', 'algolia', 'typesense', 'meilisearch'] },
  { name: 'messaging and SMS providers', members: ['twilio', 'vonage', 'messagebird', 'sinch', 'plivo'] },
  { name: 'email providers', members: ['sendgrid', 'ses', 'mailgun', 'postmark', 'mailchimp'] },
  { name: 'cloud providers', members: ['aws', 'gcp', 'azure'] },
  { name: 'payment gateways', members: ['stripe', 'adyen', 'braintree', 'checkout.com', 'worldpay'] },
  { name: 'secret stores', members: ['vault', 'secrets manager', 'parameter store', 'doppler', '1password'] },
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
