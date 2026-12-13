// Renders a UI Kit tree (react-test-renderer JSON) as indented plain text, the way a reader scans it.
import TR from '../../node_modules/react-test-renderer/index.js';
import React from '../../node_modules/react/index.js';
export const { act } = TR;
const INLINE = new Set(['Text', 'Strong', 'Em', 'Link', 'Lozenge', 'Code', 'User', 'Badge']);
// --labels: what a person reads on screen. Lozenges show their label only (‹CONFLICT›, not [CONFLICT:removed]),
// links their text, buttons their label in brackets. Without it, the dump keeps appearances and targets for checks.
const LABELS = process.argv.includes('--labels');
function inl(n) {
  if (n == null) return '';
  if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map(inl).join('');
  const k = inl(n.children || []);
  switch (n.type) {
    case 'Strong': return '**' + k + '**';
    case 'Em': return '_' + k + '_';
    case 'Link': return LABELS ? k + ' ↗' : '[' + k + '](' + (n.props.href || '') + ')';
    case 'Lozenge': return LABELS ? '‹' + k.toUpperCase() + '›' : '[' + k.toUpperCase() + (n.props.appearance ? ':' + n.props.appearance : '') + ']';
    case 'User': return '@' + (n.props.accountId || '?');
    case 'Button': return ' (' + k + (n.props.isDisabled ? ', disabled' : '') + ') ';
    default: return k;
  }
}
export function text(node, ind = '') {
  const out = [];
  const walk = (n, ind) => {
    if (n == null) return;
    if (typeof n === 'string') { if (n.trim()) out.push(ind + n); return; }
    if (Array.isArray(n)) return n.forEach((c) => walk(c, ind));
    const p = n.props || {};
    const kids = n.children || [];
    switch (n.type) {
      case 'Heading': out.push(ind + '#'.repeat(Number(String(p.as || p.size || 'h3').replace(/\D/g, '')) || 3) + ' ' + inl(kids)); return;
      case 'Text': out.push(ind + (p.size === 'small' ? '· ' : '') + inl(kids)); return;
      case 'Lozenge': case 'Strong': case 'Link': case 'User': out.push(ind + inl(n)); return;
      case 'Button': out.push(ind + (LABELS ? '[ ' + inl(kids) + ' ]' : '(Button: ' + inl(kids) + (p.appearance ? ' / ' + p.appearance : '') + (p.isDisabled ? ', disabled' : '') + ')')); return;
      case 'Inline': {
        const allInline = kids.every((c) => typeof c === 'string' || INLINE.has(c.type) || c.type === 'Button');
        if (allInline) { out.push(ind + kids.map((c) => (c.type === 'Button' ? (LABELS ? '[ ' + inl(c.children) + ' ]' : '(Button: ' + inl(c.children) + ')') : inl(c))).join('  ')); return; }
        return walk(kids, ind);
      }
      case 'SectionMessage': out.push(ind + '┌─ SectionMessage[' + (p.appearance || 'information') + ']' + (p.title ? ' ' + p.title : '')); walk(kids, ind + '│ '); out.push(ind + '└─'); return;
      case 'EmptyState': out.push(ind + '┌─ EmptyState: ' + (p.header || '') + (p.description ? ' — ' + p.description : '')); walk(kids, ind + '│ '); out.push(ind + '└─'); return;
      case 'Modal': out.push(ind + '╔═ MODAL'); walk(kids, ind + '║ '); out.push(ind + '╚═'); return;
      case 'ModalTitle': out.push(ind + '## ' + inl(kids)); return;
      case 'Textfield': case 'TextArea': out.push(ind + '[' + n.type + (p.label ? ' ' + p.label : '') + (p.placeholder ? ' placeholder="' + p.placeholder + '"' : '') + (p.value ? ' value="' + p.value + '"' : '') + ']'); return;
      case 'Label': out.push(ind + 'Label: ' + inl(kids)); return;
      case 'RadioGroup': out.push(ind + '( ) ' + (p.options || []).map((o) => o.label).join('\n' + ind + '( ) ')); return;
      case 'Toggle': out.push(ind + '[toggle ' + (p.isChecked ? 'on' : 'off') + ']' + (p.label ? ' ' + p.label : '')); return;
      case 'Spinner': out.push(ind + '(spinner' + (p.label ? ': ' + p.label : '') + ')'); return;
      case 'CodeBlock': out.push(ind + '```' + (p.text || '').split('\n').join('\n' + ind) + '```'); return;
      case 'Tab': out.push(ind + '[Tab] ' + inl(kids)); return;
      case 'DynamicTable': out.push(ind + '[Table] ' + (p.head?.cells || []).map((c) => (typeof c.content === 'string' ? c.content : '?')).join(' | ') + ' — ' + (p.rows || []).length + ' rows' + (p.emptyView ? ' (empty: ' + p.emptyView + ')' : '')); return;
      default:
        if (n.type.startsWith('prop:')) { out.push(ind + '<' + n.type.slice(5) + '>'); return walk(kids, ind + '  '); }
        return walk(kids, ind);
    }
  };
  walk(node, ind);
  return out.join('\n');
}
export async function settle(times = 8) {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
export function mount(el) {
  let r;
  act(() => { r = TR.create(el); });
  return r;
}
export function find(r, type, label) {
  const all = r.root.findAll((n) => n.type === type && (label == null || flatText(n).includes(label)));
  return all;
}
function flatText(inst) {
  if (typeof inst === 'string') return inst;
  return (inst.children || []).map(flatText).join('');
}
export async function click(r, label, type = 'Button') {
  const hits = find(r, type, label);
  if (!hits.length) throw new Error('no ' + type + ' "' + label + '"');
  await act(async () => { await hits[0].props.onClick?.(); });
  await settle();
}
export { React };
