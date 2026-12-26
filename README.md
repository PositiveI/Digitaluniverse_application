# digitaluniverse.ch

Website of Digital Universe: static pages in German and English (Astro) on AWS
(S3 + CloudFront in eu-central-1, certificate in us-east-1), infrastructure as code (AWS CDK).

| Directory | Content |
|---|---|
| `site/` | Astro site, pages under `/de/` and `/en/`, shared layout with language switch and footer, design «Orbit» |
| `infra/` | CDK app: stacks `du-shared`, `du-<stage>-cert`, `du-<stage>-web`, `du-<stage>-api` and `windsports-backend` (Windsports app, see below); CloudFront Function `functions/lang-redirect.js` |
| `infra/bootstrap/` | CDK bootstrap template (qualifier `du`, deploy role limited to `du-*` and `windsports-*` stacks, CloudFormation execution policy instead of AdministratorAccess) |
| `windsports/` | Windsports app backend (Story 6.1): Lambda `windsports-ingest` (`src/`, bundled by `infra`) writes every call of the app once to the table `windsports-events`; operator scripts `scripts/switch-api.ts` and `scripts/import-csv.ts` ([runbook](docs/windsports-umstellung.md)) |
| `stats/` | Usage-figures job of the microsite Windsports (Lambda, bundled by `infra`): reads the app's raw data read-only, writes `/data/windsports-stats.json`; `scripts/okr4-report.ts`: monthly OKR-4 report from the access logs |
| `.github/workflows/` | `deploy-test.yml`: every push to `main` goes to `test.digitaluniverse.ch`; `deploy-prod.yml`: every tag `v*` goes to `www.digitaluniverse.ch` |
| `hoststar/` | `.htaccess` for the Hoststar webspace: 301 from `digitaluniverse.ch` to `https://www.digitaluniverse.ch` |

## Development

Node 26 (`.nvmrc`), npm workspaces.

```sh
npm ci
npm run dev -w site      # local dev server
npm run typecheck        # tsc in every workspace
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
- Exception `/admin/` (German only, no language prefix): `/admin` → 301 `/admin/`; every path below
  `/admin/` without a dot (e.g. `/admin/orders/DU-2027-0001`, `/admin/kennzahlen`) gets `/admin/index.html`;
  files such as `/admin/config.json` are served unchanged.

## AWS

Account 386691060292, everything in eu-central-1 except the certificate (us-east-1). All stacks are
named `du-*` and tagged `project=digitaluniverse`. Windsports resources in the same account are never touched
by them. Exception (E06, AD-42): the stack `windsports-backend` of the Windsports app, tagged `project=windsports`
only (see «Windsports backend» below).
No Route 53: DNS stays at Hoststar.

### Bootstrap (once, locally, profile `du`)

```sh
cd infra
npx cdk bootstrap aws://386691060292/eu-central-1 aws://386691060292/us-east-1 \
  --template bootstrap/bootstrap-template.yaml \
  --qualifier du --toolkit-stack-name du-cdk-toolkit --tags project=digitaluniverse --profile du
```

The template limits the CloudFormation execution role (E04-REQ-38): without
`--cloudformation-execution-policies` it attaches the managed policies `du-cdk-cfn-exec-<region>` and
`du-cdk-cfn-exec-2-<region>` (resources `CloudFormationExecutionPolicy` and `CloudFormationExecutionPolicy2`,
split because IAM allows at most 6144 characters per policy) instead of `AdministratorAccess`. They allow only the
services of the `du-*` stacks; IAM only for `role/du-*`, `policy/du-*` and the GitHub OIDC provider,
Lambda only `function:du-*`, DynamoDB only `table/du-*`; managed policies may be attached only from an
allowed list (today `AWSLambdaBasicExecutionRole`). `infra/test/exec-policy.test.ts` fails when a stack
gets a resource type no statement covers: extend the policy, then bootstrap again.

**Re-bootstrap after Story 2.3** (once, by the operator or someone with admin rights, profile `du`):
run the command above again, without `--cloudformation-execution-policies`. An earlier bootstrap with
`AdministratorAccess` is replaced by the policy. Then check a deploy of `du-test-*` (push to `main`);
if CloudFormation reports `AccessDenied` for an action, add exactly that action to the matching
statement in `infra/bootstrap/bootstrap-template.yaml` and bootstrap again.

**Re-bootstrap after Story 2.5** (same command, once, before the first deploy of Story 2.5): the shop bucket
gets a CORS rule for the image upload, which needs `s3:PutBucketCORS` in the statement `S3Buckets` of the
execution policy. Without the new bootstrap the deploy of `du-<stage>-api` fails with `AccessDenied`.

**Re-bootstrap after Story 6.1** (same command, once, **before** merging Story 6.1 to `main`): the deploy role
(`DeployPermissions`, `CliPermissions`) and the execution policy (CloudFormation outputs, Lambda, Logs, DynamoDB,
IAM roles) also allow `windsports-*` next to `du-*`, for the stack `windsports-backend` (E06-REQ-16); no new
action, no new service. Without it the step «cdk deploy windsports-backend» of `deploy-test` fails with
`AccessDenied`. Way back: bootstrap with the template of commit `051ccbb`
([runbook](docs/windsports-umstellung.md), step 2). The variant (`BootstrapVariant`) stays, so the CLI accepts the update.

### First deployment (once, locally, profile `du`)

1. `npm run build`, then in `infra/`: `npx cdk deploy du-shared du-test-cert --profile du`.
   The certificate stack waits for DNS validation: add the validation CNAME shown in the ACM console
   (us-east-1) at Hoststar.
2. `npx cdk deploy du-test-web --profile du`, then set the CNAME `test` at Hoststar to the
   output `DistributionDomainName`.
3. Push to GitHub; from then on every push to `main` deploys `du-test-*` via OIDC (role `du-github-deploy`).

### Usage-figures job Windsports

Each `du-<stage>-web` contains the Lambda `du-<stage>-windsports-stats`: daily at 03:15 Europe/Zurich it
reads the app's raw data (read only) and writes `/data/windsports-stats.json` to the stage's `DataBucket`.
A failed run leaves the last file and mails the operator via the SNS topic `du-<stage>-alarms`.

The source of the raw data is the switch `WINDSPORTS_STATS_SOURCE` in `infra/lib/du-app.ts` (Story 6.2). It
switches the job's configuration and role together: `csv` reads `daten.csv` with `s3:GetObject` on that one
object (AD-24); `table` scans `windsports-events` of the stack `windsports-backend` (by name only) with
`dynamodb:Scan`/`dynamodb:Query` and no right on `daten.csv` (AD-44). Both readers count with the same rules
(`shared/src/windsports-rules.ts`). The switch stays `csv` until the comparison
`npm run compare-sources -w stats -- --profile du` (read only, prints sums only; exit 0 equal, 1 difference,
2 error) shows deviation 0; the release step is Schritt 7 in `docs/windsports-umstellung.md`. Failure test:
invoke with the payload `{"rawTable":"falsch"}` (table) or `{"rawKey":"missing.csv"}` (csv); the run fails and
the file stays.

After the first deploy of a stage:

1. Confirm the SNS e-mail subscription of `du-<stage>-alarms` (mail to `info@digitaluniverse.ch`).
2. Invoke the job once by hand, so the file exists before the first scheduled run:
   `aws lambda invoke --function-name du-test-windsports-stats --profile du out.json`.
   For prod (`du-prod-windsports-stats`) only after `du-prod-web` is deployed.

`du-shared` is never deployed by a workflow. After a change to it (e.g. the trust of the deploy role,
which admits `refs/heads/main` and `refs/tags/v*`), deploy it locally:
`npx cdk deploy du-shared --profile du`.

### Windsports backend (stack `windsports-backend`, Story 6.1)

Own stack of the Windsports app (AD-42), not a `du-` stack: table `windsports-events` (key `id`, on demand,
PITR, retained), Lambda `windsports-ingest` (512 MB, 25 s) behind `POST /statistic` of the REST API
`windsports-statistics` (console, not in CDK), role `windsports-ingest-role` (only `dynamodb:PutItem` on the table
and `s3:GetObject`/`s3:PutObject` on `daten.csv`). `deploy-test.yml` deploys it after `du-test-*`; it has no stage
and `deploy-prod.yml` never deploys it. The Lambda answers like the old `windsports-data`, writes each `id` once
(`attribute_not_exists(id)`) and appends new items to `daten.csv` while `CSV_ENABLED` is `true` (until Story 6.4).
It logs no field value. Table name, fields and API constants: `shared/src/windsports-events.ts`.

Switching the API and importing the old CSV are operator steps, in this order, described in German in
[docs/windsports-umstellung.md](docs/windsports-umstellung.md):

```sh
npm run switch-api -w windsports -- --to ingest --profile du            # dry run (default)
npm run switch-api -w windsports -- --to ingest --profile du --apply    # way back: --to data --apply
npm run import-csv -w windsports -- --profile du --dry-run              # then without --dry-run; repeatable
```

The admin page `/admin/windsports/` (Story 6.3, see «Admin (Verwaltung)») reads the same table; the operator
checks it on `test` in Schritt 8 of the runbook before the next release tag.

### OKR-4 report: microsite Windsports → shop (monthly, locally)

The teaser links of the microsite carry `?src=windsports` (no cookie, no script). Once a month the operator
counts, from the CloudFront access logs of prod, how many visits of `/de|en/windsports/` move on to a shop
page with that parameter. The script only lists and reads the logs (`ListObjectsV2`, `GetObject`), prints
one line per month and never prints an IP address, a user agent or a log line; it writes no file.

```sh
aws sso login --profile <sso>
aws cloudformation describe-stacks --stack-name du-prod-web --profile <sso> \
  --query "Stacks[0].Outputs[?OutputKey=='AccessLogBucketName'].OutputValue" --output text
npm run okr4 -w stats -- --bucket <AccessLogBucketName> --profile <sso> --from 2027-01 --to 2027-03
```

```text
Monat    Besuche  Wechsel   Anteil
2027-01      412       17    4.1 %
```

Options: `--prefix` (default `cloudfront/`), `--from` / `--to` as `YYYY-MM` (both optional). A visit is a
GET with status 200 on the microsite; the same IP, user agent and day count once; user agents with bot,
crawl, spider or preview are left out. A log file without `#Fields` line is skipped with a note; an access
error ends with exit code 1 and the name of the error (e.g. `Fehler: AccessDenied`). Goal: at least 3 % (OKR-4).

## Release to www (prod)

`www.digitaluniverse.ch` is the stage `prod` (stacks `du-prod-cert` in us-east-1, `du-prod-api` and
`du-prod-web`). It is deployed by `.github/workflows/deploy-prod.yml` when a tag `v*` is pushed:
`npm ci` → typecheck → `npm test` (builds) → `npm run check:release -w site` → OIDC login →
`cdk deploy 'du-prod-*'`. The `du-test-*` stacks are not touched. Since Story 2.3 the prod build contains
the shop, the checkout, the terms and the admin `/admin/`; `du-prod-web` routes `/api/*` to `du-prod-api`.

**Release gate** (`shared/src/release-check.ts`, the only rule; used by `check:release` and by the CDK
app with `DU_STAGE=prod`): the release is blocked and every file is named while

- a file of `site/dist` contains `PLATZHALTER` (text files, and PNG files byte-wise, e.g. the
  placeholder Twint QR `shop/twint-qr.png`);
- `content/shop.json` (VAT note) or `content/shop/twint-qr.png` contains `PLATZHALTER`;
- the catalogue the build used (`site/.build/catalog.json`, Story 2.4) is missing, invalid or lists a
  product that may not be listed on `www`: a visible product without price, or a listed product with `PLATZHALTER` in a
  text or alt text. Products are no longer files: they are edited in `/admin/artikel` (see «Shop»).
  On `www` the API already refuses to list a product with `PLATZHALTER` or a 3D rendering
  (`product_not_listable`); the public catalogue carries no rendering flag, so the gate cannot see it.

Placeholders live in:

- `site/src/imprint.ts`: operator data of the imprint and the privacy policy;
- `site/src/consulting.ts`: the consulting microsite Enterprise Architektur still lacks only the name
  (taken from `imprint.ts`) and the portrait: the flag `portraitPending` and the alt texts `portraitAlt`;
  while the flag is `true` the page shows `site/src/assets/portrait-placeholder.svg`, which is marked
  `PLATZHALTER` too. Services, profile, experience, credentials and references are filled in;
- `site/src/pages/de/datenschutz.astro`, `site/src/pages/en/privacy.astro`: the retention period of
  contact e-mails (2 years), not yet confirmed by the operator, and the release mark of the section on
  orders («PLATZHALTER: Entwurf, vom Betreiber zu prüfen und freizugeben. Aufbewahrung 10 Jahre rechtlich prüfen, D-3.»);
- `site/src/components/shop/TermsPage.astro`: the release mark of the drafted terms (AGB) DE/EN;
- `content/shop.json` (VAT note), `content/shop/twint-qr.png` (placeholder QR);
- the products in the admin `/admin/artikel` of each stage (prices, texts, `rendering` images).

The operator releases a text by checking it and deleting its release mark.

```sh
npm run build && npm run check:release -w site   # locally: exit 1 and the list of blockers
cd infra && DU_STAGE=prod npx cdk synth          # fails with the same list while a blocker is left
git tag v1.0.0 && git push origin v1.0.0         # release (only after check:release passes)
```

### Microseite Enterprise Architektur ein-/ausblenden

The build switch `DU_EA` (`site/src/features.ts`, `eaEnabled()`) shows or hides the consulting microsite
Enterprise Architektur, e.g. to release www without it while its texts still contain `PLATZHALTER`.

| `DU_EA` | Effect |
| --- | --- |
| unset or empty | default from `EA_DEFAULT` in `site/src/features.ts`: `on` |
| `on` | as today: `/de/enterprise-architektur/` and `/en/enterprise-architecture/` are built, the home page shows three cards, the EA card links to the microsite |
| `off` | no EA page and no EA asset (stylesheet, portrait stand-in) is built; the home page shows two cards and does not mention EA in its description and intro; the privacy pages keep the section on contact by e-mail without the hint to the EA page |
| anything else (e.g. `aus`, `true`) | the build fails and names the value and the allowed values |

The value is trimmed and case-insensitive (` Off ` = `off`). The workflows read it from GitHub repository
variables (Settings → Secrets and variables → Actions → Variables), so the operator switches without a code
change: `DU_EA_TEST` for test (`deploy-test.yml`, which also builds and tests once with `DU_EA=off`) and
`DU_EA_PROD` for www (`deploy-prod.yml`, and the prod build in `deploy-test.yml`). A change takes effect with
the next deploy. With `off` the release gate does not name any EA file; the gate itself is unchanged. The
redirect of `/enterprise-architektur/` (CloudFront Function) stays and leads to the 404 page while `off`.

```sh
DU_EA=off npm test                                                    # build and all suites without EA
DU_EA=off DU_STAGE=prod npm run build && npm run check:release -w site # release gate without EA files
```

Step-by-step guide for the operator (German): [docs/admin-ea-schalter.md](docs/admin-ea-schalter.md).

### Steps of the operator for the first release (Story 1)

1. Deliver the imprint data (name, postal address, e-mail, UID if any) and enter it in
   `site/src/imprint.ts`; check the texts on `test.digitaluniverse.ch`.
2. For the consulting microsite: deliver the portrait (replace the import in
   `site/src/components/Consulting.astro`, set `portraitPending = false`, write the real alt text in
   `site/src/consulting.ts`); the name comes with the imprint data. Set a reference's `client` only
   with the client's written approval.
3. Confirm the retention period of contact e-mails in the privacy pages (DE/EN) and remove its
   `PLATZHALTER`.
4. Send a test mail via the contact link of the microsite on `test.digitaluniverse.ch` and check that
   it arrives in the `info@digitaluniverse.ch` mailbox.
5. Set the tag `v1.0.0` (see above). The first run creates `du-prod-cert`; the wildcard certificate
   `*.digitaluniverse.ch` validates with the CNAME that is already at Hoststar.
6. At Hoststar, set the CNAME `www` to the output `DistributionDomainName` of `du-prod-web`.
   The old `www` record is replaced and the old site disappears.
7. At Hoststar, first enable SSL (Let's Encrypt) for `digitaluniverse.ch`: the ACM wildcard
   `*.digitaluniverse.ch` does not cover the apex, so without it `https://digitaluniverse.ch` fails
   with a certificate error instead of redirecting. Then upload `hoststar/.htaccess` to the web root of
   `digitaluniverse.ch`: it redirects
   `http(s)://digitaluniverse.ch/<path>` with 301 to `https://www.digitaluniverse.ch/<path>`.
   The apex record, MX and SPF stay unchanged; never set a CNAME on the apex (mail).
8. Check: `curl -I http://digitaluniverse.ch/` and `curl -I https://digitaluniverse.ch/` (valid
   certificate, no `-k`) → 301 to `https://www.digitaluniverse.ch/`;
   `curl -I https://www.digitaluniverse.ch/` → 302 to `/de/` or `/en/` (cookie `lang`, then `Accept-Language`).

## Design

Design «Orbit» from the brand folder (DESIGN.md, BRAND.md): tokens as CSS variables in
`site/src/styles/tokens.css`, base styles in `site/src/styles/global.css`, web dark only.
Fonts Poppins, Inter and JetBrains Mono come from `@fontsource` (latin subset) and are served from the
own domain; logo `site/src/assets/du-mark.svg`, favicon `site/public/favicon.svg`. Nothing is loaded
from other domains at runtime (a test checks the build).

The home page shows the areas from `site/src/areas.ts`. A card links only when its `href` is set
(«Zur Seite →» / «Zum Shop →»); otherwise it is no link and says «Seite folgt» / «Shop folgt».

The budget `du-monthly-cost` (USD 5 per month) e-mails `info@digitaluniverse.ch`.
CloudFront access logs are written to the access log bucket (output `AccessLogBucketName`,
prefix `cloudfront/`) and kept 395 days.

## Shop

The shop (3D-printed parts) is built on every stage: `/de/shop/` (group tiles), `/de/shop/<group>/` and
`/de/shop/<slug>/` (product page), the same paths under `/en/`. Slugs are equal in both languages,
so the language switch leads to the same product. Orderable products (status `visible` with a price)
have «In den Warenkorb»; the cart lives in `localStorage` (`du-cart`, never in a cookie), the checkout
is `/de/shop/kasse/` / `/en/shop/checkout/`, the confirmation with the Twint QR code
`/de/shop/bestaetigung/` / `/en/shop/confirmation/`, the terms `/de/agb/` / `/en/terms/` (draft with a
release mark). The footer of every shop page links the terms of the page language. Product slugs
`kasse`, `checkout`, `bestaetigung` and `confirmation` are reserved. The area card «3D-Druckteile»
on the home page links to the shop.

- **Products (Story 2.4):** each product is a record `PRODUCT/<slug>` in the table `du-<stage>-orders`
  with `order`, `status`, `price`, `shipping`, `name`, `short`, `description` (paragraphs) and `images`, texts in
  `de` and `en`, and a `version`. The operator edits price, shipping, status, texts and order in the admin
  `/admin/artikel` (see «Admin»); every change is written to a history (`PRODUCTLOG#<slug>`, kept 2 years)
  and publishes the public catalogue `/data/shop/products.json` (shop bucket, output `ShopBucketName` of
  `du-<stage>-api`, CloudFront `/data/shop/*`, `Cache-Control: public, max-age=0, must-revalidate`).
  Images live in the shop bucket under `data/shop/img/<slug>/<id>-l|s.<ext>` (`<id>` a ULID, `l` long edge
  at most 1400 px, `s` at most 640 px). `content/products/` is only the seed (below).
- **New products and images (Story 2.5):** see «Admin». A product the build does not know yet (created or
  listed after the last deploy) shows at once: catalogue and teasers clone `<template>` cards and link to the
  detail route `/de/shop/artikel/?id=<slug>` / `/en/shop/item/?id=<slug>` (`noindex`, one static page per
  language, filled from the live catalogue). `/de/shop/<slug>/` of such a product hits the 404 page, which
  forwards to the detail route when the live catalogue lists the slug (`location.replace`, no indexable
  page). The next deploy builds its own page. The language switch keeps `?id=`; `lang-redirect` translates
  only the pair `artikel`/`item`, never product slugs. `artikel` and `item` are reserved slugs, as is `neu`.
- **Seed:** the first deploy of `du-<stage>-api` copies `content/products/*.json` and their images once
  into the table and the bucket (custom resource `ProductsSeed`, marker `SEED/products`); existing
  products are never overwritten, a later deploy changes nothing. A product without price is seeded
  `hidden` (on `www` also one with `PLATZHALTER` or a rendering), so the shop starts empty.
- **Migrations (Story 2.6):** the custom resource also gets the property `migrations` (list in
  `SEED_MIGRATIONS`, `infra/lib/api-stage.ts`); a new entry makes the next deploy run the seed function
  again. `shipping-default-500` gives every product record without `shipping` the value `500`
  (version-conditioned, logged in `PRODUCTLOG#<slug>` with actor `seed`, then the catalogue is republished);
  it never changes a record that has `shipping` (also `0` or `null`), so a second run changes nothing.
- **Built state and live catalogue:** `npm run build` first runs `site/scripts/fetch-catalog.mjs`: with
  `DU_CATALOG_URL` (set by the deploy workflows) it reads the published catalogue of the stage and builds
  exactly its listed products as pages; without it, or on 404 (first deploy), it falls back to
  `content/products/` with the seed rules (warning); any other failure stops the build. The result is
  `site/.build/catalog.json` (ignored by git). In the browser, catalogue, product pages and teasers load
  the live catalogue and overlay price, status and texts; a product that is no longer listed disappears
  from catalogue and teasers, its page says «Dieses Teil ist nicht mehr erhältlich.» and cannot be
  bought. A newly listed product shows at once through the detail route (above); **its own static page comes
  with the next deploy** (re-run the workflow).
- **Artikelgruppen:** a product is in any number of groups (also none). Each group is a record
  `GROUP/<slug>` in the same table (name, short text, description, SEO title and meta description DE/EN,
  order, status `visible`/`hidden`, one image under `data/shop/img/<slug>/`; history `GROUPLOG#<slug>`).
  The shop start `/de/shop/` shows **only** the visible groups as tiles (image or a designed fallback);
  each visible group has a page `/de/shop/<group>/` / `/en/shop/<group>/` (same slug in both languages,
  fixed after creation; breadcrumb Shop › group) with its products. Group and product slugs share
  `/<lang>/shop/<slug>/`, so the API refuses a collision (400 `slug_taken`); `gruppe`/`group` are
  reserved for the live route `/de/shop/gruppe/?id=` / `/en/shop/group/?id=` (`noindex`) of a group the
  build does not know yet. The public catalogue `products.json` carries the visible groups (`groups`, by
  order) and each product its visible groups (`groups`): one file, one revision, no new bucket object.
  A catalogue without `groups` (published before the groups) counts every product in `outdoor` and takes
  the groups from the seed `content/groups/*.json` (Camping, Discgolf, Outdoor). The seed writes these
  groups once (marker `SEED/groups`, never overwriting); the migration `groups-outdoor-initial` puts every
  product record without `groups` into `outdoor`. A group is deleted only while empty (400 `group_not_empty`).
- **Status:** `visible` (listed), `sold-out` (listed with «Ausverkauft» / «Sold out»), `hidden`
  (no catalogue entry, no page, no teaser).
- **Price:** integer in Rappen without shipping, VAT as stated in the VAT note of
  `content/shop.json` (`3900` = CHF 39.00), 100 to 1'000'000; required for `visible`, optional for
  `sold-out` and `hidden` (shown without amount).
- **Shipping (Story 2.6):** integer in Rappen per product, `0` to 1'000'000, default `500` (CHF 5.00;
  a seed file without `shipping` and a public catalogue without it mean 500); `null` only for
  `hidden`. Shown as «zzgl. Versand CHF 5.00» / «plus shipping CHF 5.00» next to every amount. An order
  pays the highest shipping of its ordered lines once (no sum, no threshold, Switzerland only); the
  operator changes it in `/admin/artikel` (column and field «Versand»).
- **Settings:** `content/shop.json` holds `launchDate` (start of the shop on `www`, `YYYY-MM-DD`, provisional
  `2027-01-15`; the metrics count from it; a missing or invalid date fails the build), the VAT note shown
  with every price and the absence text.
  A text in `absence.de` / `absence.en` appears on the catalogue and every product page; an empty
  string shows nothing. Change it and deploy.
- **Teaser:** `site/src/components/shop/ProductTeaser.astro` (`slug`, `lang`) shows name, image and price
  with one link to the product page; it renders nothing for an unknown or hidden product.
- **Stage:** unset, `test`, `dev` and `prod` all build the shop; any other value of `DU_STAGE` fails the
  build (fail-closed). `DU_STAGE=prod` (set on the job in `deploy-prod.yml`) arms the CDK prod guard:
  the CDK app refuses to synthesize while a release blocker is left (see «Release to www»).
- **Placeholders:** missing facts (material and dimensions, VAT note) are marked `PLATZHALTER` in the
  seeded texts and in `content/shop.json`; on `www` the admin refuses to list a product with it.
- **Images:** at most 3 per product, served from the shop bucket (`/data/shop/img/`, only with the image type the
  presigned POST fixed and the API checked), never processed by the build. An image with `rendering: true` is a 3D
  rendering; all seeded images are. BRAND.md «Bildwelt» asks for photos of the real parts in use (upload in
  the admin, Story 2.5); on `www` a product with a rendering cannot be listed. A listed product needs at
  least one image and a description in both languages (all stages).

Steps of the operator: (1) enter prices and check the texts in `/admin/artikel` on `test`; (2) check the
VAT note in `content/shop.json`; (3) re-run the test workflow so newly listed products get their pages,
review the shop on `test.digitaluniverse.ch` and approve it.

## Order API and mails

The checkout sends `POST /api/orders`; CloudFront forwards `/api/*` uncached to the HTTP API of the stage,
on `test` and (since Story 2.3) on `www`. Logs hold only order number, error code and status.

- **Stacks:** `du-test-api` / `du-prod-api` (table `du-<stage>-orders` with PITR, deletion protection and
  Retain; Lambda `du-<stage>-orders-public`; HTTP API with throttling 10/s, burst 20). The web stacks
  read the API host as a stack output; `du-<stage>-api` does not depend on `du-shared`. The SES domain
  identity `digitaluniverse.ch` (Easy DKIM 2048, no MAIL FROM domain) lives in `du-shared`.
- **Workspaces:** `shared/` holds the rules used by checkout, API and CDK (products, order input, status,
  dates); `api/` the Lambda (core in `api/src/orders.ts`, tested without AWS).
- **Prices (Story 2.4):** `orders-public` reads the products of an order from the table
  (`GetItem`/`BatchGetItem` on `PRODUCT/*` only, strongly consistent), so the price of an order is always
  the current one of the admin; each order line copies name and price.
- **Order amounts (Story 2.6):** the order record stores `shipping` (highest shipping of the lines) and
  `total` = sum of the lines + `shipping`, both computed on the server; the answer adds `subtotal`.
  Confirmation, mails and the admin show Zwischensumme, Versand and Total. Orders from before Story 2.6
  have no `shipping`: they keep their total and show the shipping as «inbegriffen» / «included».
- **Data in the Lambda:** mail templates (`content/mail/*.json`) and the Twint QR
  (`content/shop/twint-qr.png`) are bundled at synth time; the seed function gets `content/products/`.
  Change one of them and deploy. The generated module
  is written to `infra/cdk.out/api-data/` and injected by esbuild (a `define` of that size exceeds the
  Windows command line).
- **Mails:** «ordered» to the buyer (DE/EN, QR inline) and «Neue Bestellung» to info@digitaluniverse.ch,
  both from and with reply to info@digitaluniverse.ch. Every status change in the admin sends the mail of
  the new status in the order language (`content/mail/{paid,production,shipped,cancelled}.{de,en}.json`;
  `paid` names the ship date = payment + 7 calendar days, `shipped` the tracking number with a Swiss Post
  link if one was entered, `cancelled` the reason chosen in the admin and the operator's note, see
  «Storno-Grund»). A failed mail never fails the order or the status change; it is noted in the
  order's `mailLog` and shown in red in the admin («Mail nochmals senden» sends it again).
- **Release gate:** `check:release` also searches PNG files, so the placeholder QR
  (`shop/twint-qr.png`) blocks `www`.

Steps of the operator (once, locally, profile `du`):

1. `npx cdk deploy du-shared --profile du` (adds the SES identity).
2. Add the three DKIM CNAMEs at Hoststar: names and values are the outputs `DkimRecord1Name` …
   `DkimRecord3Value` of `du-shared`. Do not change MX, SPF or DMARC.
3. Request SES production access for eu-central-1. **Until then SES is in the sandbox:** mails go only
   to verified addresses; orders still succeed and the failure is noted in `mailLog`.
4. Replace `content/shop/twint-qr.png` with the real Twint QR code (PNG, about 240–600 px, without the
  word PLATZHALTER).
5. Enter the prices in `/admin/artikel`; without a price a product cannot be listed or ordered.
6. Push to `main`: `deploy-test.yml` deploys `du-test-api` and `du-test-web`.

## Admin (Verwaltung)

`/admin/` on `test` and `www` (Story 2.3, AD-21): one static page in German, `noindex`, routing in the
browser: `/admin/` (orders with tiles, tabs «Zu tun», «Alle», «Versendet», «Storniert» and deadline lines),
`/admin/orders/<number>` (status track, order, mail log, panel «Nächster Schritt», «Person bekannt»,
«Testbestellung», «Mail nochmals senden»), `/admin/kennzahlen` (OKR-1, OKR-2, OKR-5 by AD-22; test
orders never count, months in Swiss time, from `launchDate`), `/admin/windsports/` (Story 6.3, below).

- **Login:** Cognito user pool `du-<stage>-admin` in `du-<stage>-api` (plan Lite, no self sign-up, sign-in
  with e-mail, MFA required with an authenticator app (TOTP) only, deletion protection, retained on stack
  delete). Hosted login page on the domain `du-<stage>-admin-386691060292.auth.eu-central-1.amazoncognito.com`
  (output `AdminLoginDomain`); app client `du-<stage>-admin` without secret, authorization code flow with
  PKCE, scope `openid`, callback and logout `<site>/admin/`, tokens 1 h (refresh 12 h, not used).
  The access token lives in `sessionStorage` only; «Abmelden» clears it and ends the Cognito session.
- **API:** `GET /api/admin/orders`, `POST /api/admin/orders/{orderNumber}/status`,
  `PATCH /api/admin/orders/{orderNumber}`, `POST /api/admin/orders/{orderNumber}/mail` and
  `ANY /api/admin/{proxy+}`, all behind a JWT authorizer (issuer = user pool, audience = app client):
  without a valid token API Gateway answers 401. Lambda `du-<stage>-orders-admin` may only query the
  index `GSI1`, read and update `ORDER#*` items and send mail (no put, delete or scan). A status change
  is conditional on the current status (`from`); a second tab gets 409 and the admin reloads.
  Nothing cancels an order by itself: «Storno fällig» is only a hint.
- **Storno-Grund:** «Stornieren …» asks for a reason (required, no preselection): «wegen nicht bezahlt»
  (`unpaid`) or «auf Kundenwunsch» (`customer_request`), plus an optional «Nachricht an den Käufer» (at most
  1000 characters). The API requires `cancelReason` for `to: cancelled` (else 400 `invalid_cancel_reason`),
  takes `cancelNote` (control characters removed, trimmed; longer: 400) and rejects both for any other status;
  both are stored with the status change. The mail «storniert» follows the reason (unpaid: no payment within
  14 days; customer request: cancelled as asked, a payment is refunded) and shows the note as a paragraph of
  its own. Orders cancelled before the reason existed count as «wegen nicht bezahlt».
- **Artikel (Story 2.4):** `/admin/artikel` (list with status, price, check line, order ↑/↓, deleted
  products, «Katalog veröffentlichen» when the published catalogue is behind) and `/admin/artikel/<slug>`
  (status, price in CHF, name, short text and description DE/EN, images read-only, history, delete).
  API `GET /api/admin/products`, `GET|PUT|DELETE /api/admin/products/{slug}` (`ETag`/`If-Match`: without
  `If-Match` 428, a stale version 409 `version_conflict` with the current product), `GET
  /api/admin/products/{slug}/history`, `PUT /api/admin/catalog/order`,
  `POST /api/admin/catalog/publish`. Lambda `du-<stage>-products-admin` may only touch
  `PRODUCT*`, `PRODUCTLOG#*` and `CATALOG` items and the shop bucket; `orders-public` only reads `PRODUCT*`.
  Each change publishes the catalogue; if publishing fails the change is saved and the list offers
  «Katalog veröffentlichen». A deleted product cannot be restored (it stays in the history and in
  existing orders).
- **Gruppen (Artikelgruppen):** `/admin/gruppen` (list with order, image, product count, status, deleted
  groups), `/admin/gruppen/neu` and `/admin/gruppen/<slug>` (texts and SEO DE/EN, order, «Sichtbar» /
  «Verborgen», one image with the same upload pipeline as products, history, delete only when empty). API
  `GET|POST /api/admin/groups`, `GET|PUT|DELETE /api/admin/groups/{slug}` (`If-Match`, 409
  `version_conflict`), `GET /api/admin/groups/{slug}/history`, `POST /api/admin/groups/{slug}/image`; same
  Lambda and JWT authorizer, its key condition now also allows `GROUP` and `GROUPLOG#*`. The product
  editor assigns groups with checkboxes (only existing groups, otherwise 400 `invalid_product`).
- **Anlegen (Story 2.5):** «+ Artikel anlegen» opens `/admin/artikel/neu`: names, short texts DE/EN and the
  address (`/shop/<slug>`, proposed from the German name: lower case, ä→ae, ö→oe, ü→ue, ß→ss, at most 60
  characters; reserved: the shop's own page slugs, `artikel`, `item`, `neu`). «Als Entwurf speichern»
  creates the product hidden (`POST /api/admin/products`, 201, order = last + 10, history `create`); the
  address is fixed from then on, the editor opens `/admin/artikel/<slug>`. Images follow after this first
  save. An address of an existing product is refused (400 `product_exists`); the address of a deleted
  product can be used again (its history stays under the same address); at most 50 products (`catalog_full`).
- **Bilder (Story 2.5):** three slots per product; choose or drop files (JPG, PNG, WebP, at most 10 MB; the
  browser checks the first bytes), replace, remove, order with «← Nach vorne» / «Nach hinten →», alt texts
  DE/EN required, «3D-Darstellung» only for saved images. The browser shrinks each photo to `l` (1400 px) and
  `s` (640 px), WebP 0.82 (JPEG 0.82 without a WebP encoder, PNG only for transparency), asks
  `POST /api/admin/products/{slug}/images` (`contentType`, `bytes` of the original, `replaces` when 3 images
  are saved) for two presigned POSTs (5 minutes, 1 byte to 3 MB, fixed key, `Content-Type` and
  `Cache-Control`) and uploads both straight to the shop bucket (CORS: only `POST` from the stage's own
  origin); image data never passes Lambda or API Gateway. Saving checks every new image in the bucket
  (both variants, type by magic bytes, size by the header; otherwise 400 `invalid_image` and the files are
  deleted); removed or replaced images are deleted after the save. Uploads that no product names are
  deleted after 24 hours, at the next publish. No editing, no cropping, no videos, no variants.
- **Windsports (Story 6.3, AD-43 to AD-45):** navigation «Windsports», `/admin/windsports/`: tiles (sessions,
  watches, countries, newest month «Neuester Monat»), bar charts «Sessions pro Monat» and «Uhren pro Monat» with a month table,
  breakdowns by activity, app version, watch model and country (top 10 plus «Übrige», month selection,
  default «Alle Monate») and a world map: the build writes `/admin/windsports-world.svg` from the border data
  of `@rapideditor/country-coder` (`site/src/admin-world.ts`), the page draws one circle per point on it. No
  tiles, fonts or libraries from another host. API `GET /api/admin/windsports` behind the same JWT
  authorizer (401 without token), Lambda `du-<stage>-windsports-admin` (512 MB, 10 s, logs 30 days) whose
  role may only `dynamodb:Scan` and `dynamodb:Query` the table `windsports-events` (by name from
  `shared/src/windsports-events.ts`; nothing on `du-<stage>-orders` or the shop bucket). It scans every page
  with a projection on nine attributes and counts with the rules of the usage-figures job
  (`shared/src/windsports-report.ts` on top of `WindsportsCounter`): months from `ActivityStart`, countries
  without minimum, sessions without a valid date in the totals and on the map only. The answer has no
  `watch_id` and no `id`, coordinates rounded to 3 decimals; the log holds only an error name. Before the
  table exists the API answers 503 `raw_table_missing` and the page says «Tabelle fehlt noch»; any other
  failure is 500 `internal` with «Neu laden», without a partial result.
- **Configuration:** the deploy writes `/admin/config.json` (region, user pool, client, login domain) to
  the web bucket. Locally (`npm run dev -w site`) there is no such file and the page says «Konfiguration fehlt».
- **CloudFront:** `/api/admin/*` has its own cache policy (`du-<stage>-admin-api`: `Authorization` in the
  cache key so it reaches the API, TTL 0); the API answers with `cache-control: no-store`.

Create the operator's user (once per stage, profile `du`; never committed, no password in the repo):

```sh
POOL=$(aws cloudformation describe-stacks --stack-name du-test-api --profile du --region eu-central-1 \
  --query "Stacks[0].Outputs[?OutputKey=='AdminUserPoolId'].OutputValue" --output text)
aws cognito-idp admin-create-user --user-pool-id "$POOL" --username info@digitaluniverse.ch \
  --user-attributes Name=email,Value=info@digitaluniverse.ch Name=email_verified,Value=true \
  --desired-delivery-mediums EMAIL --profile du --region eu-central-1
```

Cognito mails a temporary password. At the first login on `/admin/` set a new password (at least 14
characters) and scan the QR code with an authenticator app; every later login asks for the code.
For `www` repeat with `--stack-name du-prod-api` after the first prod deploy.

### Go-live of the shop on www: steps of the operator (Story 2.3/2.4, in this order)

1. Deliver the real Twint QR image (`content/shop/twint-qr.png`, today the placeholder PNG).
2. Create the Cognito user (commands above) on `test` and set up TOTP; try the admin on
   `test.digitaluniverse.ch/admin/`. Story 2.4 rollout: push to `main` (deploys `du-test-*`, seeds the
   products hidden) → enter prices and set status in `/admin/artikel` on `test` → re-run the test
   workflow so the listed products get their pages → review the shop on `test`.
3. Bootstrap again locally with the execution policy (see «Bootstrap», operator or someone with admin rights).
4. Check and approve the AGB, the privacy section on orders and the VAT note: delete the release marks
   in `TermsPage.astro`, `datenschutz.astro`, `privacy.astro` and the `PLATZHALTER` in `content/shop.json`;
   have the retention of 10 years checked legally (D-3). The system never deletes an order: after 10 years
   the operator deletes old orders by hand (DynamoDB console, table `du-prod-orders`).
5. Photos of the parts in use instead of the renderings (upload with Story 2.5): on `www` a product with
   a rendering or `PLATZHALTER` cannot be listed.
6. Confirm `launchDate` in `content/shop.json` (the day of the first release with the shop on `www`).
7. When `npm run build && npm run check:release -w site` passes, set the tag `v*` (see «Release to www»).
   The first prod deploy seeds the products hidden, so `www` starts with an empty shop.
   Then create the Cognito user for `du-prod-api`, enter the prices and set the status in
   `/admin/artikel` on `www`, and re-run the prod workflow (same tag) so the listed products get pages.
8. Place a test order on `www`, mark it «Testbestellung» in the admin and play it through to «versendet».

