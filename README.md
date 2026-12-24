# digitaluniverse.ch

Website of Digital Universe: static pages in German and English (Astro) on AWS
(S3 + CloudFront in eu-central-1, certificate in us-east-1), infrastructure as code (AWS CDK).

| Directory | Content |
|---|---|
| `site/` | Astro site, pages under `/de/` and `/en/`, shared layout with language switch and footer |
| `infra/` | CDK app: stacks `du-shared`, `du-<stage>-cert`, `du-<stage>-web`; CloudFront Function `functions/lang-redirect.js` |
| `infra/bootstrap/` | CDK bootstrap template (qualifier `du`, deploy role limited to `du-*` stacks) |
| `.github/workflows/` | `deploy-test.yml`: every push to `main` goes to `test.digitaluniverse.ch` |

## Development

Node 26 (`.nvmrc`), npm workspaces.

```sh
npm ci
npm run dev -w site      # local dev server
npm run typecheck        # tsc in site and infra
npm test                 # builds the site, then runs all Vitest suites
npm run ci               # typecheck + test, what CI runs before deploying
```

`cdk synth` needs no AWS login, only a built site:

```sh
npm run build
cd infra && npx cdk synth
```

## Language routing

- `/de/...` and `/en/...` are the pages; the CloudFront Function serves `index.html` of the directory.
- Every other path (e.g. `/`, `/impressum/`) is redirected (302) to a language: cookie `lang` first,
  otherwise the `Accept-Language` tag with the highest `q` (`de*` → German, everything else → English).
- The switch in the header links to the same page in the other language and sets the cookie
  `lang` (the only cookie of the site). Without JavaScript the link still works, but nothing is remembered.
- Unknown pages get `/404.html` with status 404; it contains both languages and a script shows the
  language of the path prefix.
- Slugs that differ per language are listed in `site/src/i18n.ts` and in the function (a test keeps them equal).

## AWS

Account 386691060292, everything in eu-central-1 except the certificate (us-east-1). All stacks are
named `du-*` and tagged `project=digitaluniverse`. Windsports resources in the same account are never touched.
No Route 53: DNS stays at Hoststar.

### Bootstrap (once, locally, profile `du`)

```sh
cd infra
npx cdk bootstrap aws://386691060292/eu-central-1 aws://386691060292/us-east-1 \
  --template bootstrap/bootstrap-template.yaml \
  --qualifier du --toolkit-stack-name du-cdk-toolkit --tags project=digitaluniverse --profile du
```

### First deployment (once, locally, profile `du`)

1. `npm run build`, then in `infra/`: `npx cdk deploy du-shared du-test-cert --profile du`.
   The certificate stack waits for DNS validation: add the validation CNAME shown in the ACM console
   (us-east-1) at Hoststar.
2. `npx cdk deploy du-test-web --profile du`, then set the CNAME `test` at Hoststar to the
   output `DistributionDomainName`.
3. Push to GitHub; from then on every push to `main` deploys `du-test-*` via OIDC (role `du-github-deploy`).

The budget `du-monthly-cost` (USD 5 per month) e-mails `info@digitaluniverse.ch`.
CloudFront access logs are written to the access log bucket (output `AccessLogBucketName`,
prefix `cloudfront/`) and kept 395 days.
