# digitaluniverse.ch

Website of Digital Universe: static pages in German and English (Astro) on AWS
(S3 + CloudFront in eu-central-1, certificate in us-east-1), infrastructure as code (AWS CDK).

| Directory | Content |
|---|---|
| `site/` | Astro site, pages under `/de/` and `/en/`, shared layout with language switch and footer, design «Orbit» |
| `infra/` | CDK app: stacks `du-shared`, `du-<stage>-cert`, `du-<stage>-web`; CloudFront Function `functions/lang-redirect.js` |
| `stats/` | Usage-figures job of the microsite Windsports (Lambda, bundled by `infra`): reads the app's raw data read-only, writes `/data/windsports-stats.json`; `scripts/okr4-report.ts`: monthly OKR-4 report from the access logs |
| `infra/bootstrap/` | CDK bootstrap template (qualifier `du`, deploy role limited to `du-*` stacks) |
| `.github/workflows/` | `deploy-test.yml`: every push to `main` goes to `test.digitaluniverse.ch`; `deploy-prod.yml`: every tag `v*` goes to `www.digitaluniverse.ch` |
| `hoststar/` | `.htaccess` for the Hoststar webspace: 301 from `digitaluniverse.ch` to `https://www.digitaluniverse.ch` |

## Development

Node 26 (`.nvmrc`), npm workspaces.

```sh
npm ci
npm run dev -w site      # local dev server
npm run typecheck        # tsc in site, infra and stats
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

### Usage-figures job Windsports

Each `du-<stage>-web` contains the Lambda `du-<stage>-windsports-stats`: daily at 03:15 Europe/Zurich it
reads the app's raw data (read only) and writes `/data/windsports-stats.json` to the stage's `DataBucket`.
A failed run leaves the last file and mails the operator via the SNS topic `du-<stage>-alarms`.

After the first deploy of a stage:

1. Confirm the SNS e-mail subscription of `du-<stage>-alarms` (mail to `info@digitaluniverse.ch`).
2. Invoke the job once by hand, so the file exists before the first scheduled run:
   `aws lambda invoke --function-name du-test-windsports-stats --profile du out.json`.
   For prod (`du-prod-windsports-stats`) only after `du-prod-web` is deployed.

`du-shared` is never deployed by a workflow. After a change to it (e.g. the trust of the deploy role,
which admits `refs/heads/main` and `refs/tags/v*`), deploy it locally:
`npx cdk deploy du-shared --profile du`.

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

`www.digitaluniverse.ch` is the stage `prod` (stacks `du-prod-cert` in us-east-1 and `du-prod-web`).
It is deployed by `.github/workflows/deploy-prod.yml` when a tag `v*` is pushed:
`npm ci` → typecheck → `npm test` (builds) → `npm run check:release -w site` → OIDC login →
`cdk deploy 'du-prod-*'`. The `du-test-*` stacks are not touched.

`check:release` fails and names the files while `site/dist` contains `PLATZHALTER`. Placeholders live in:

- `site/src/imprint.ts`: operator data of the imprint and the privacy policy;
- `site/src/consulting.ts`: the consulting microsite Enterprise Architektur still lacks only the name
  (taken from `imprint.ts`) and the portrait: the flag `portraitPending` and the alt texts `portraitAlt`;
  while the flag is `true` the page shows `site/src/assets/portrait-placeholder.svg`, which is marked
  `PLATZHALTER` too. Services, profile, experience, credentials and references are filled in;
- `site/src/pages/de/datenschutz.astro`, `site/src/pages/en/privacy.astro`: the retention period of
  contact e-mails (2 years), not yet confirmed by the operator.

No release can go to www before all of them are filled in.

```sh
npm run build && npm run check:release -w site   # locally: exit 1 while a PLATZHALTER is left
git tag v1.0.0 && git push origin v1.0.0         # release
```

### Steps of the operator for the first release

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

The shop (3D-printed parts) is built on `test` only for now: `/de/shop/` (catalogue) and
`/de/shop/<slug>/` (product page), the same paths under `/en/`. Slugs are equal in both languages,
so the language switch leads to the same product. Orderable products (status `visible` with a price)
have «In den Warenkorb»; the cart lives in `localStorage` (`du-cart`, never in a cookie), the checkout
is `/de/shop/kasse/` / `/en/shop/checkout/`, the confirmation with the Twint QR code
`/de/shop/bestaetigung/` / `/en/shop/confirmation/`, the terms `/de/agb/` / `/en/terms/` (PLATZHALTER
until Story 2.3). Product slugs `kasse`, `checkout`, `bestaetigung` and `confirmation` are reserved.

- **Products:** one file per product in `content/products/<slug>.json` (file name = `slug`) with
  `order`, `status`, `price`, `name`, `short`, `description` (paragraphs) and `images`, texts in `de` and `en`.
  Images live in `content/products/images/`. The build fails with a clear error on a broken file
  (file name ≠ slug, unknown key, unknown status, empty text, missing image, more than 3 images,
  the same `order` in two files).
- **Status:** `visible` (listed), `sold-out` (listed with «Ausverkauft» / «Sold out»), `hidden`
  (no catalogue entry, no page, no teaser).
- **Price:** integer in Rappen incl. shipping within Switzerland, VAT as stated in the VAT note of
  `content/shop.json` (`3900` = CHF 39.00);
  `null` while not delivered (shown as `CHF PLATZHALTER`).
- **Settings:** `content/shop.json` holds the VAT note shown with every price and the absence text.
  A text in `absence.de` / `absence.en` appears on the catalogue and every product page; an empty
  string shows nothing. Change it and deploy.
- **Teaser:** `site/src/components/shop/ProductTeaser.astro` (`slug`, `lang`) shows name, image and price
  with one link to the product page; it renders nothing for an unknown or hidden product.
- **Stage:** with `DU_STAGE=prod` (set on the job in `deploy-prod.yml`) no shop page and no teaser is
  built, so `www` has no shop until it goes live. Unset, `test` or `dev` build the shop; any other
  value fails the build (fail-closed). `deploy-test.yml` runs `DU_STAGE=prod npm test` before the test
  build, and the CDK app refuses a prod deploy (`DU_STAGE=prod`) whose `site/dist` contains
  `de/shop` or `en/shop`. Local `npx cdk synth` without `DU_STAGE` is not guarded.
- **Placeholders:** missing facts (prices, material and dimensions, VAT note) are marked `PLATZHALTER`
  in the product files and in `content/shop.json`. `check:release` scans the built site, and the prod
  build has no shop: it names the shop placeholders only once the shop is built for prod (go-live,
  Story 2.3). Until then run it after a test build (`npm run build && npm run check:release -w site`)
  to see them.
- **Images:** PNG, JPEG or WebP files in `content/products/images/` (at most ~1400 px wide, at most 3
  per product); the build
  delivers them as webp under `/_astro/`. The current images are 3D renderings from the operator;
  BRAND.md «Bildwelt» asks for photos of the real parts in use, to be added before go-live.

Steps of the operator: (1) deliver the prices in CHF, material, dimensions and what is in the box,
and photos of the parts in use; (2) check the drafted product texts and the VAT note in
`content/shop.json`; (3) review the shop on `test.digitaluniverse.ch` and approve it.

## Order API and mails

Ordering on `test` (Story 2.2): the checkout sends `POST /api/orders`; CloudFront on `test` forwards `/api/*`
uncached to the HTTP API of the stage. `du-prod-api` is deployed too, but `www` gets no `/api/*` route
until the shop goes live (Story 2.3). Logs hold only order number, error code and status.

- **Stacks:** `du-test-api` / `du-prod-api` (table `du-<stage>-orders` with PITR, deletion protection and
  Retain; Lambda `du-<stage>-orders-public`; HTTP API with throttling 10/s, burst 20). The web stacks
  read the API host as a stack output; `du-<stage>-api` does not depend on `du-shared`. The SES domain
  identity `digitaluniverse.ch` (Easy DKIM 2048, no MAIL FROM domain) lives in `du-shared`.
- **Workspaces:** `shared/` holds the rules used by checkout, API and CDK (products, order input, status,
  dates); `api/` the Lambda (core in `api/src/orders.ts`, tested without AWS).
- **Data in the Lambda:** catalogue (`content/products/*.json`), mail templates (`content/mail/*.json`)
  and the Twint QR (`content/shop/twint-qr.png`) are bundled at synth time. Change one of them and
  deploy; the price in the API is always the one of the deployed product files. The generated module
  is written to `infra/cdk.out/api-data/` and injected by esbuild (a `define` of that size exceeds the
  Windows command line).
- **Mails:** «ordered» to the buyer (DE/EN, QR inline) and «Neue Bestellung» to info@digitaluniverse.ch,
  both from and with reply to info@digitaluniverse.ch. A failed mail never fails the order; it is noted
  in the order's `mailLog`.
- **Release gate:** `check:release` also searches PNG files, so the placeholder QR
  (`shop/twint-qr.png`) and the AGB placeholder block `www` as long as the shop is built.

Steps of the operator (once, locally, profile `du`):

1. `npx cdk deploy du-shared --profile du` (adds the SES identity).
2. Add the three DKIM CNAMEs at Hoststar: names and values are the outputs `DkimRecord1Name` …
   `DkimRecord3Value` of `du-shared`. Do not change MX, SPF or DMARC.
3. Request SES production access for eu-central-1. **Until then SES is in the sandbox:** mails go only
   to verified addresses; orders still succeed and the failure is noted in `mailLog`.
4. Replace `content/shop/twint-qr.png` with the real Twint QR code (PNG, about 240–600 px, without the
  word PLATZHALTER).
5. Enter the prices in `content/products/*.json`; without a price a product cannot be ordered.
6. Push to `main`: `deploy-test.yml` deploys `du-test-api` and `du-test-web`.

