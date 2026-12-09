# Weather API (Cloudflare Worker)

Weather forecast REST API in TypeScript, running as a Cloudflare Worker
([Hono](https://hono.dev)). It fetches forecasts from the Visual Crossing API
for the regions and locations in `src/config/*.yml`, and scrapes WTA trip
reports. Browser clients authenticate with Cloudflare Turnstile and a
short-lived session token.

| Environment | URL | Deployed |
|---|---|---|
| staging | https://staging-weather-api.weekendwanderings.com | Automatically on every push to master |
| prod | https://weather-api.weekendwanderings.com | Manually (Actions → *Deploy Worker*) |

## Quick start

```sh
yarn
cp .dev.vars.example .dev.vars   # then fill in VC_API_KEY
yarn dev                         # wrangler dev on http://localhost:8787
```

## Commands

```sh
yarn dev                 # Run the Worker locally (wrangler dev)
yarn lint                # ESLint with auto-fix
yarn prettier-format     # Prettier
yarn test                # Jest: shared-core unit tests (*.test.ts)
yarn test:coverage       # ... with coverage
yarn cf:typecheck        # Typecheck the Worker
yarn cf:test             # Vitest in workerd: Worker integration tests (*.spec.ts)
yarn cf:deploy:staging   # Manual deploys (CI normally does this)
yarn cf:deploy:prod
```

The pre-commit hook runs lint-staged, `yarn test` and `yarn cf:typecheck`.

## Documentation

- [CLAUDE.md](CLAUDE.md): architecture and conventions
- [docs/CI-CD.md](docs/CI-CD.md): workflows, deploys, rollback
- [docs/CLOUDFLARE-MIGRATION.md](docs/CLOUDFLARE-MIGRATION.md): migration log and runbook (secrets, Turnstile, cache)
- [docs/DEPENDABOT.md](docs/DEPENDABOT.md): automated dependency updates

## Blogs : 
- https://overreacted.io/
- https://kentcdodds.com/blog?q=react


## TODO :
- cacheing
- using cookies (customize views)
- cleaner error handling 
  - https://blog.logrocket.com/async-await-in-typescript/
  - https://www.toptal.com/express-js/routes-js-promises-error-handling
- morgan module
- REST endpoints 
    - /regions /regions/:regionId
    - /locations /locations/:locationId
    - /regions/:regionId/locations
    - tests
- REST forecast endpoint
    - /forecasts/regions/:all
    - /forecasts/regions/:regionId
    - tests
- use interfaces for API call
```javascript
interface StringValidator {
  isAcceptable(s: string): boolean;
}
let lettersRegexp = /^[A-Za-z]+$/;
let numberRegexp = /^[0-9]+$/;
class LettersOnlyValidator implements StringValidator {
  isAcceptable(s: string) {
    return lettersRegexp.test(s);
  }
}
class ZipCodeValidator implements StringValidator {
  isAcceptable(s: string) {
    return s.length === 5 && numberRegexp.test(s);
  }
}
```
- DOTENV : https://www.npmjs.com/package/dotenv

## TODO - later
- compbine react and express and deploy via : https://nx.dev/getting-started/intro


## Look into these articles : 
- boiler plate code - https://javascript.plainenglish.io/skeleton-for-node-js-apps-written-in-typescript-444fa1695b30
- https://github.com/santoshshinde2012/node-boilerplate
- advanced test setup : https://javascript.plainenglish.io/beginners-guide-to-testing-jest-with-node-typescript-1f46a1b87dad
- monorepo plus deployment tool : https://nx.dev/getting-started/intro
- async / awai - https://zellwk.com/blog/async-await-in-loops/

