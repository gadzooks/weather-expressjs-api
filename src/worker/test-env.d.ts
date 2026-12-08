// Types the `env` exported by 'cloudflare:test' as the Worker's Env.
type WorkerTestEnv = import('./env').Env;

declare namespace Cloudflare {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Env extends WorkerTestEnv {}
}
