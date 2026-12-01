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
    members: ['pii', 'personal data', 'email address', 'phone number', 'home address', 'date of birth', 'dob', 'ssn', 'social security number', 'passport number', 'ip address', 'full name'],
  },
  {
    name: 'cardholder data',
    keys: ['cardholder', 'cardholder data', 'card data', 'payment card data', 'chd'],
    members: ['card number', 'card numbers', 'pan', 'cvv', 'cvc', 'card payload', 'card expiry', 'expiry date', 'track data', 'primary account number'],
  },
  {
    name: 'secrets',
    keys: ['secret', 'secrets', 'credential', 'credentials'],
    members: ['api key', 'password', 'private key', 'access key', 'access token', 'client secret', 'signing key', 'connection string'],
  },
  {
    name: 'non-production environments',
    keys: ['non-prod', 'non-production', 'nonprod', 'lower environment', 'lower environments', 'test environment', 'test environments'],
    members: ['staging', 'qa', 'dev', 'development', 'uat', 'sandbox', 'load-test', 'preprod', 'pre-production', 'demo environment', 'test environment'],
  },
  {
    name: 'schema changes',
    keys: ['schema', 'schema change', 'schema changes', 'database schema'],
    members: ['schema', 'column', 'columns', 'migration', 'migrations', 'rename', 'drop', 'alter'],
  },
  {
    name: 'manual changes',
    keys: ['click-ops', 'clickops', 'manual change', 'manual changes'],
    members: ['click-ops', 'clickops', 'by hand', 'manually', 'manual change', 'aws console', 'in the console'],
  },
];

const key = (s) => tokenize(s).join(' ');

export const CLASSES = RAW.map((c) => ({
  name: c.name,
  keys: new Set(c.keys.map(key)),
  members: [...new Set(c.members.map(key))].map((m) => m.split(' ')),
}));

/** The class whose abstract name is exactly this phrase (canonical anchors), if any. */
export function classFor(anchors) {
  const k = anchors.join(' ');
  if (!k) return null;
  return CLASSES.find((c) => c.keys.has(k)) || null;
}

/** Concrete member phrases for a class name, e.g. PHI → [["date","of","birth"], ["dob"], …]. */
export function membersFor(anchors) {
  const c = classFor(anchors);
  return c ? c.members.filter((m) => m.join(' ') !== anchors.join(' ')) : [];
}
