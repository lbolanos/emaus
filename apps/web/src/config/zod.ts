import { config } from 'zod';

// zod 4 compiles object schemas with `new Function` and probes for it the first time
// one is built. The site's CSP has no 'unsafe-eval', so the probe is caught but the
// browser still reports a blocked eval on every page. `jitless` skips both.
// `main.ts` loads this before anything that builds a schema: the probe runs only once,
// so setting it later changes nothing.
config({ jitless: true });
