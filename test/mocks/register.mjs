// Redirect Forge runtime packages to in-memory fakes: node --import ./test/mocks/register.mjs
import { register } from 'node:module';
register('./loader.mjs', import.meta.url);
