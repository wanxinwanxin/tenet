// Starter guardrails: ready-made team decisions for engineering teams that handle card data
// (PCI DSS scope) or run SOX-scoped financial systems. A team installs them as ordinary decisions
// on a Confluence page, then reviews, edits or retires each one. They are a starting point written
// by Tenet's authors, not an interpretation of PCI DSS or SOX, and installing them makes nobody
// compliant.
//
// Each entry: a statement the team would write, why, and the rule Tenet enforces. The rule lists
// the words tickets actually use (synonyms, product names, abbreviations), so a team starts with
// good coverage instead of only the statement's own words.

export const PAYMENTS_PACK = {
  key: 'payments-change-control',
  title: 'Starter guardrails: card data and change control',
  intro:
    'Starter guardrails for engineering teams that handle card data (PCI DSS scope) or run SOX-scoped financial systems. ' +
    'They were written by Tenet’s authors as a starting point: review them with your security and compliance owners, edit the wording, ' +
    'assign an owner to each, and delete what does not apply. They are not an interpretation of PCI DSS or SOX, and installing them does not make anyone compliant.',
  items: [
    {
      key: 'no-card-data-in-logs',
      statement: 'Never log cardholder data: no card numbers (PAN), CVV or full card payloads in logs, traces, error reports or analytics events.',
      why: 'Logs, traces and error trackers are copied widely and kept for months; card data in them pulls every downstream system into PCI DSS scope.',
      avoid: ['cardholder data', 'card number', 'PAN', 'CVV', 'CVC', 'card payload', 'full request body', 'track data'],
      prefer: ['masked PAN (last four digits)'],
    },
    {
      key: 'no-sad-after-auth',
      statement: 'Do not store sensitive authentication data (CVV, full track data or PIN blocks) after authorisation; encryption does not make it acceptable.',
      why: 'Card verification codes, track data and PINs may not be kept once a payment is authorised.',
      avoid: ['CVV', 'CVC', 'CVV2', 'security code', 'track data', 'PIN block'],
    },
    {
      key: 'tokens-not-pans',
      statement: 'Services must never store raw card numbers; store the token from the tokenisation vault instead.',
      why: 'Every database that holds raw card numbers is in PCI DSS scope; tokens keep it out.',
      avoid: ['raw card number', 'card number', 'full card number', 'PAN', 'primary account number'],
      prefer: ['tokenisation vault'],
    },
    {
      key: 'chd-stays-in-cde',
      statement: 'Never copy cardholder data to analytics, data warehouses, test or other non-production systems; it stays in the cardholder data environment (CDE).',
      why: 'Each copy outside the CDE extends scope and is rarely protected as well as the original.',
      avoid: ['card number', 'PAN', 'card payload', 'payments database'],
    },
    {
      key: 'no-prod-data-in-test',
      statement: 'Production data must not be used in test, staging, QA or development environments unless it is masked first.',
      why: 'Non-production environments have weaker access controls and are not in the change-control boundary.',
      avoid: ['production data', 'prod data', 'production snapshot', 'prod snapshot', 'production dump', 'prod dump', 'production backup', 'customer data'],
    },
    {
      key: 'change-ticket',
      statement: 'Production changes to settlement, ledger, payment and reporting systems need an approved change ticket before release.',
      why: 'Changes to financial systems without documented approval are a common audit finding.',
      requires: { when: 'settlement, ledger, payment, payout, reporting', also: 'production, prod, release, deploy', must: 'approved change ticket, CAB approval, change request' },
    },
    {
      key: 'no-self-approval',
      statement: 'Never self-approve a production change.',
      why: 'Separation of duties: the author and the approver of a change are different people.',
      avoid: ['self-approve', 'self-approval', 'self-merge', 'approve my own', 'skip review', 'skip approval', 'bypass review', 'merge without review'],
    },
    {
      key: 'emergency-changes',
      statement: 'Emergency production changes need a retroactive change ticket within one business day.',
      why: 'Emergency fixes skip the normal approval, so they are recorded and reviewed afterwards.',
      requires: { when: 'hotfix, emergency fix, emergency change, emergency', also: 'production, prod, release, deploy', must: 'retroactive change ticket, change ticket' },
    },
    {
      key: 'no-secrets-in-code',
      statement: 'Never put secrets in source code, config files, tickets or chat.',
      why: 'Secrets in repositories and tickets are copied, cached and rarely rotated. Applications read them from the secrets manager at runtime.',
      // No preferred secret store in the statement or the rule: it would make every other
      // "vault" (the card vault) look like a rival secret store.
      avoid: ['API key', 'password', 'private key', 'access token', 'connection string', 'client secret'],
    },
    {
      key: 'no-shared-accounts',
      statement: 'No shared, generic or default accounts on production systems; every person signs in as themselves.',
      why: 'Shared accounts make it impossible to tell who made a change.',
      avoid: ['shared account', 'shared login', 'generic account', 'default password', 'default credentials', 'shared admin', 'team account'],
    },
    {
      key: 'payment-page-scripts',
      statement: 'Third-party scripts on payment and checkout pages need a security review before release.',
      why: 'Scripts on payment pages can read what customers type; each one is inventoried and reviewed.',
      requires: { when: 'third-party script, script, widget, tag manager, pixel, analytics tag, SDK', also: 'checkout, payment page, payment form, card form', must: 'security review' },
    },
    {
      key: 'tls-for-card-data',
      statement: 'Cardholder data and settlement files are only sent over SFTP or TLS 1.2 or later.',
      why: 'Plain HTTP, FTP or email transfers of card data or settlement files expose them in transit.',
    },
  ],
};

export const PACKS = [PAYMENTS_PACK];

export function packByKey(key) {
  return PACKS.find((p) => p.key === key) || null;
}
