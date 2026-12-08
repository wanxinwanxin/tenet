import { handler } from '../../src/resolvers.js';
import { site } from '@forge/api';
import { state } from './forge-react.mjs';
export const log = [];
export async function invoke(functionKey, payload) {
  return handler({ call: { functionKey, payload }, context: { ...state.ctx, localId: 'ari:cloud:ecosystem::extension/00000000-0000-0000-0000-000000000000/x/static/tenet' } }, { principal: { accountId: site.me } });
}
export const rovo = { open: async (o) => { log.push(['rovo.open', o]); } };
export const router = { navigate: async (p) => { log.push(['router.navigate', p]); }, open: async (p) => { log.push(['router.open', p]); } };
export const view = { getContext: async () => state.ctx, close: async () => {}, refresh: async () => {} };
export const showFlag = (o) => { log.push(['flag', o]); return { close() {} }; };
export const requestJira = async () => { throw new Error('requestJira not faked'); };
export const requestConfluence = requestJira;
