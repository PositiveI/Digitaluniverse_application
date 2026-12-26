# Windsports: Umstellung auf die Tabelle windsports-events

Diese Anleitung richtet sich an den Betreiber. Sie führt Schritt für Schritt durch die Umstellung der
Windsports-App von `daten.csv` auf die DynamoDB-Tabelle `windsports-events` (Story 6.1, AD-42). Die
Garmin-App bleibt unverändert: gleicher Endpunkt, gleiche Antworten.

Was der Code liefert:

- Stack `windsports-backend` (`infra/lib/windsports-backend.ts`): Tabelle `windsports-events`, Lambda
  `windsports-ingest`, Rolle `windsports-ingest-role`, Log-Gruppe `/aws/lambda/windsports-ingest`, alle mit
  Tag `project=windsports`.
- `windsports-ingest` speichert jeden Aufruf genau einmal (bedingtes Schreiben je `id`), antwortet wie
  `windsports-data` und hängt jeden neuen Eintrag weiterhin an `daten.csv` an (Doppelschreiben, Schalter
  `CSV_ENABLED`, abschalten erst mit Story 6.4, frühestens am 2027-01-09).
- Umschaltskript `windsports/scripts/switch-api.ts` und Importskript `windsports/scripts/import-csv.ts`,
  beide mit Trockenlauf.
- Story 6.2: Der Kennzahlen-Job `du-<stage>-windsports-stats` kann die Rohdaten aus der Tabelle lesen. Der
  Schalter `WINDSPORTS_STATS_SOURCE` in `infra/lib/du-app.ts` stellt Quelle und Rechte des Jobs gemeinsam
  um (`csv`: nur `s3:GetObject` auf `daten.csv`; `table`: nur `dynamodb:Scan` und `dynamodb:Query` auf
  `windsports-events`). Er steht auf `csv`, bis Schritt 7 ihn umstellt. Dazu das Vergleichsskript
  `stats/scripts/compare-sources.ts` (nur lesend, gibt nur Summen aus).
- Story 6.3: Die Verwaltung zeigt unter `/admin/windsports/` (Navigation «Windsports») Sessions und Uhren
  pro Monat, die Aufschlüsselung nach Aktivität, App-Version, Uhrenmodell und Land und eine Weltkarte mit
  den Spots. Die Zahlen liefert `GET /api/admin/windsports` (Lambda `du-<stage>-windsports-admin`, nur
  `dynamodb:Scan` und `dynamodb:Query` auf `windsports-events`) nach dem Cognito-Login, ohne `watch_id` und
  ohne `id`, Koordinaten auf 3 Nachkommastellen gerundet. Prüfung in Schritt 8.

Nicht verändert werden: die Garmin-App, Pfad `/statistic`, Stage `windsports`, Authorizer `basic_auth` und
Stage-Einstellungen der API `windsports-statistics`, die Lambda `windsports-data` und die Rolle
`WebLambdaCsvFunction`. Der Kennzahlen-Job liest weiter `daten.csv`, bis Sie in Schritt 7 den Schalter
umstellen.

Den Namen des Buckets der App finden Sie nur in `infra/lib/windsports-raw.ts`. Er steht bewusst nicht in
dieser Anleitung.

## Voraussetzungen

- Lokaler Checkout des Repositorys auf dem Branch mit Story 6.1, Node 26, `npm ci` ausgeführt.
- AWS CLI mit dem SSO-Profil `du` (Konto 386691060292). Vor jedem Schritt mit AWS:

  ```sh
  aws sso login --profile du
  ```

- Für den Duplikat-Test (Schritt 6): die Basic-Auth-Zugangsdaten der App (nicht im Repository).

Halten Sie die Reihenfolge ein: **erst deployen, dann umschalten, dann importieren.** Der Import überspringt
vorhandene `id`s; so fehlt kein Aufruf zwischen Import und Umschalten.

Jeder Schritt nennt Befehl, System, Erwartung und Rückweg. Wenn eine Erwartung nicht eintrifft: anhalten,
Rückweg nehmen, nicht weitermachen.

## Schritt 1: Änderungen prüfen (plan_checkpoint)

**System:** lokaler Rechner, nur lesend.

```sh
npm run typecheck
npm test
cd infra
npx cdk diff windsports-backend --profile du
npx cdk synth windsports-backend > ../windsports-backend.template.yaml
git diff 051ccbb -- bootstrap/bootstrap-template.yaml
```

**Erwartung:**

- Tests grün.
- `cdk diff` zeigt nur neue Ressourcen: eine Tabelle `windsports-events`, eine Lambda `windsports-ingest`,
  eine Rolle `windsports-ingest-role` mit einer Inline-Policy, eine Log-Gruppe und eine Lambda-Permission.
- Die Policy der Rolle erlaubt nur `dynamodb:PutItem` auf `windsports-events` und `s3:GetObject` /
  `s3:PutObject` auf `daten.csv`, dazu die verwaltete Policy `AWSLambdaBasicExecutionRole`.
- Die Lambda-Permission lässt nur `arn:aws:execute-api:eu-central-1:386691060292:togqfji5fj/windsports/POST/statistic` zu.
- Der Diff der Bootstrap-Vorlage ergänzt nur `windsports-*` neben `du-*` (CloudFormation, Lambda, Logs,
  DynamoDB, IAM-Rollen), keine neue Aktion und keinen neuen Dienst.

Löschen Sie die Datei `windsports-backend.template.yaml` danach wieder (`rm ../windsports-backend.template.yaml`).

**Rückweg:** nicht nötig, nichts verändert.

## Schritt 2: Bootstrap-Update einspielen (vor dem Merge)

**System:** AWS, CloudFormation-Stack `du-cdk-toolkit` in eu-central-1 und us-east-1, lokal mit Profil `du`.

Ohne dieses Update verweigert die Deploy-Rolle den Stack `windsports-backend` (`AccessDenied`), und der
Workflow `deploy-test` scheitert im letzten Schritt.

```sh
cd infra
npx cdk bootstrap aws://386691060292/eu-central-1 aws://386691060292/us-east-1 \
  --template bootstrap/bootstrap-template.yaml \
  --qualifier du --toolkit-stack-name du-cdk-toolkit --tags project=digitaluniverse --profile du
```

**Erwartung:** beide Regionen melden `Environment ... bootstrapped`. In IAM enthalten die Policies
`du-cdk-cfn-exec-eu-central-1` und `du-cdk-cfn-exec-2-eu-central-1` zusätzlich `windsports-*`.

**Rückweg:** Bootstrap mit der Vorlage vor Story 6.1. Das geht erst, wenn nichts mehr den Stack braucht, in
dieser Reihenfolge: (a) API zurückschalten (`npm run switch-api -w windsports -- --to data --profile du --apply`,
Schritt 4); (b) Stack entfernen (`cd infra && npx cdk destroy windsports-backend --profile du`, die Tabelle
bleibt); (c) den Schritt «cdk deploy windsports-backend» aus `.github/workflows/deploy-test.yml` entfernen und
pushen. Sonst scheitert `deploy-test` bei jedem Push mit `AccessDenied`, und der Stack lässt sich nicht mehr
ändern oder löschen. Danach:

```sh
cd infra
git show 051ccbb:infra/bootstrap/bootstrap-template.yaml > ../bootstrap-vor-6-1.yaml
npx cdk bootstrap aws://386691060292/eu-central-1 aws://386691060292/us-east-1 \
  --template ../bootstrap-vor-6-1.yaml \
  --qualifier du --toolkit-stack-name du-cdk-toolkit --tags project=digitaluniverse --profile du
rm ../bootstrap-vor-6-1.yaml
```

## Schritt 3: Stack windsports-backend deployen

**System:** GitHub (Merge auf `main`), danach AWS über den Workflow `deploy-test`.

Mergen Sie den Branch auf `main` und pushen Sie. Der Workflow `deploy-test` deployt zuerst `du-test-*` und
danach `windsports-backend` über die OIDC-Rolle. Ein Release-Tag (`deploy-prod`) deployt den Stack nie.

Alternative ohne Workflow (lokal):

```sh
npm run build
cd infra
npx cdk deploy windsports-backend --profile du
```

**Erwartung:** Workflow grün (Schritt «cdk deploy windsports-backend»). In der Konsole gibt es die Tabelle
`windsports-events` (On-Demand, Point-in-Time-Recovery an, Löschschutz an) und die Lambda
`windsports-ingest`. Die App schreibt noch über `windsports-data`; an ihr ändert sich nichts.

```sh
aws dynamodb describe-continuous-backups --table-name windsports-events --profile du \
  --query "ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus"
```

zeigt `"ENABLED"`.

**Rückweg:** Das Umschalten (Schritt 4) bleibt aus; die App merkt nichts. Wenn der Stack weg soll:
`cd infra && npx cdk destroy windsports-backend --profile du`. Die Tabelle bleibt dabei stehen (Retain und
Löschschutz); Lambda, Rolle und Log-Gruppe werden entfernt.

## Schritt 4: API auf windsports-ingest umschalten

**System:** AWS, REST-API `windsports-statistics` (togqfji5fj), Methode `POST /statistic`, Stage `windsports`.

Zuerst der Trockenlauf (Standard, ändert nichts):

```sh
npm run switch-api -w windsports -- --to ingest --profile du
```

**Erwartung Trockenlauf:** Ausgabe mit Ressource, Authorizer und genau zwei geplanten Aufrufen:
`UpdateIntegration ... patch replace /uri = ...function:windsports-ingest/invocations` und
`CreateDeployment ... stageName=windsports`, danach «Trockenlauf: nichts geändert». Bricht das Skript ab
(Integration zeigt nicht auf `windsports-data`, Typ nicht `AWS_PROXY`, kein Lambda-Authorizer), nicht
weitermachen.

Vor dem Umschalten prüfen, dass `windsports-ingest` existiert und die API sie aufrufen darf:

```sh
aws lambda get-policy --function-name windsports-ingest --profile du --query Policy --output text
```

**Erwartung:** eine Policy mit Principal `apigateway.amazonaws.com` und `SourceArn`
`arn:aws:execute-api:eu-central-1:386691060292:togqfji5fj/windsports/POST/statistic`. Fehlt die Lambda oder
die Policy (`ResourceNotFoundException`), nicht umschalten: Schritt 3 ist nicht fertig.

Hinweis: `CreateDeployment` rollt den aktuellen Stand der ganzen API aus. Haben Sie in der Konsole
Änderungen an der API gemacht, aber nicht ausgerollt, gehen diese mit. Machen Sie vorher keine solchen
Änderungen.

Dann umschalten:

```sh
npm run switch-api -w windsports -- --to ingest --profile du --apply
```

**Erwartung:** «Umgeschaltet auf windsports-ingest: Pfad, Authorizer und AWS_PROXY gleich, neue
Deployment-ID ...». Das Skript liest nach dem Umschalten alles neu und endet mit Exit-Code 1, wenn etwas
abweicht. Notieren Sie Datum und Uhrzeit (UTC) des Umschaltens für Schritt 6.

Meldet das Skript «Achtung: die Integration zeigt schon auf windsports-ingest, ist aber vielleicht nicht
ausgerollt», ist die API halb umgeschaltet: denselben Befehl noch einmal starten (er rollt dann nur die Stage
aus und prüft) oder den Rückweg nehmen.

**Sofort danach, vor dem Import:** Starten Sie auf der Uhr eine Aktivität mit der App und sehen Sie ins Log
(keine Feldwerte, nur `recorded`, `duplicate` oder Fehlernamen):

```sh
aws logs tail /aws/lambda/windsports-ingest --since 10m --profile du
```

**Erwartung:** die App zeigt keine Fehlermeldung, und zur Zeit des Starts steht eine Zeile
`"msg":"recorded","csv":true`. Ein leeres Log heisst nicht «alles gut»: Fehlt z. B. die Aufrufberechtigung,
antwortet API Gateway mit 500, ohne die Lambda aufzurufen, und diese Aufrufe landen weder in der Tabelle noch
in `daten.csv`. Erscheint keine Zeile oder zeigt die App einen Fehler: sofort den Rückweg nehmen.

**Rückweg:**

```sh
npm run switch-api -w windsports -- --to data --profile du --apply
```

Die App schreibt danach wieder über `windsports-data` nur in `daten.csv`. Die Einträge in der Tabelle
bleiben; ein späterer Import (Schritt 5) ergänzt fehlende Zeilen.

## Schritt 5: alte CSV-Zeilen importieren

**System:** AWS, liest `daten.csv` im Bucket der App, schreibt in `windsports-events`.

Zuerst der Trockenlauf:

```sh
npm run import-csv -w windsports -- --profile du --dry-run
```

**Erwartung Trockenlauf:** nur Zahlen, keine Feldwerte:

```text
gelesen:      32870
übersprungen: 12 (doppelte id: 10, leere id: 2)
abweichende Spaltenzahl: 3 (trotzdem übernommen, Werte evtl. verschoben)
zu schreiben: 32858 (Trockenlauf, nichts geschrieben; Tabelle windsports-events)
```

(Zahlen erfunden.) Meldet das Skript «Abbruch, nichts geschrieben: unbekannte Spalte ...» oder «Kopfzeile
ohne Spalte id» (Exit-Code 2), nicht weitermachen und die Kopfzeile prüfen lassen.

Dann der Import:

```sh
npm run import-csv -w windsports -- --profile du
```

**Erwartung:** `geschrieben` plus `vorhanden` ≥ `zu schreiben` aus dem Trockenlauf (die CSV wächst durch
das Doppelschreiben weiter); `fehlgeschlagen: 0`. `vorhanden` sind Aufrufe, die seit dem Umschalten schon in
der Tabelle stehen; sie bleiben unverändert. `abweichende Spaltenzahl` zählt Zeilen mit mehr oder weniger
Zellen als die Kopfzeile (z. B. ein Komma in einem Wert, das `windsports-data` nicht quotiert hat); sie werden
übernommen, ihre Werte können verschoben sein.

Den Import dürfen Sie beliebig oft wiederholen: vorhandene Einträge bleiben unverändert, beim zweiten Lauf
ist `geschrieben: 0`. Meldet das Skript Fehler (`fehlgeschlagen` > 0, Exit-Code 1), starten Sie es einfach
noch einmal.

Mit einer lokalen Kopie statt S3: `--file <pfad>/daten.csv` (die Datei danach löschen, sie enthält
Personendaten).

**Rückweg:** nicht nötig; der Import ändert keine bestehenden Einträge. Muss die Tabelle trotzdem auf einen
früheren Stand zurück: Point-in-Time-Recovery in eine neue Tabelle (Konsole DynamoDB → Backups → Restore
to point in time), danach Story-Entscheid, wie es weitergeht.

## Schritt 6: Abgleich

**System:** AWS, nur lesend; dazu die Uhr und ein curl-Aufruf.

1. **Anzahl Einträge** (die CLI blättert selbst durch alle Seiten und summiert):

   ```sh
   aws dynamodb scan --table-name windsports-events --select COUNT --profile du --query Count
   ```

   **Erwartung:** gleich `geschrieben` + `vorhanden` aus Schritt 5, plus die Aufrufe seit dem Import.

2. **Echte Aktivität:** Starten Sie auf der Uhr eine Aktivität mit der App.
   **Erwartung:** die App zeigt keine Fehlermeldung; im Log von `windsports-ingest` erscheint zur Zeit des
   Starts eine Zeile `"msg":"recorded","csv":true`
   (`aws logs tail /aws/lambda/windsports-ingest --since 10m --profile du`). Die Anzahl aus Punkt 1 steigt
   mindestens um 1; bei laufendem Verkehr anderer Nutzer kann sie mehr steigen.

3. **Duplikat:** Ein POST mit einer `id`, die schon in der Tabelle steht. Erfinden Sie keine Test-id: sie
   bliebe für immer in Tabelle und CSV. Eine vorhandene id holen (sie nicht weitergeben):

   ```sh
   aws dynamodb scan --table-name windsports-events --limit 1 --projection-expression id --profile du \
     --max-items 1 --query "Items[0].id.S" --output text
   aws dynamodb get-item --table-name windsports-events --key '{"id":{"S":"<id>"}}' --profile du > vorher.json
   curl -s -u '<benutzer>:<passwort>' -H 'Content-Type: application/json' \
     -d '{"id":"<id>"}' \
     https://togqfji5fj.execute-api.eu-central-1.amazonaws.com/windsports/statistic
   aws dynamodb get-item --table-name windsports-events --key '{"id":{"S":"<id>"}}' --profile du > nachher.json
   cmp vorher.json nachher.json && rm vorher.json nachher.json
   ```

   **Erwartung:** Antwort `{"message":"Statistical data successfully recorded."}`; im Log steht
   `"msg":"duplicate"`; der Eintrag ist unverändert (`cmp` meldet nichts); `daten.csv` bekommt keine neue Zeile.
   Ersetzen Sie Benutzer und Passwort durch die Zugangsdaten der App und geben Sie sie nicht weiter. Die
   beiden JSON-Dateien enthalten Personendaten: danach löschen.

4. **24 Stunden später:** Vergleich mit der API-Gateway-Metrik der Stage `windsports` für die 24 Stunden
   nach dem Umschalten (Zeiten in UTC anpassen):

   ```sh
   for m in Count 4XXError 5XXError; do
     aws cloudwatch get-metric-statistics --namespace AWS/ApiGateway --metric-name $m \
       --dimensions Name=ApiName,Value=windsports-statistics Name=Stage,Value=windsports \
       --start-time 2027-01-02T10:00:00Z --end-time 2027-01-03T10:00:00Z \
       --period 86400 --statistics Sum --profile du --query "Datapoints[0].Sum"
   done
   ```

   **Erwartung:** `Count` − `4XXError` − `5XXError` ist gleich der Anzahl neuer Einträge im selben Zeitraum
   (Anzahl jetzt minus Anzahl beim Umschalten), bis auf erklärbare Unterschiede: wiederholte Aufrufe der App
   mit derselben `id` und der Duplikat-Test aus Punkt 3 zählen in der Metrik, aber nicht als neuer Eintrag
   (im Log als `"msg":"duplicate"`); ein Lambda-Timeout zählt als `5XXError`. Jeder Unterschied muss sich so
   erklären lassen. Dazu im Log von `windsports-ingest` keine Zeile `put failed` und keine Timeouts:

   ```sh
   aws logs filter-log-events --log-group-name /aws/lambda/windsports-ingest \
     --filter-pattern '?"put failed" ?"Task timed out" ?"csv append failed"' --profile du --query "length(events)"
   ```

**Rückweg bei Abweichung:** sofort zurückschalten (Schritt 4, Rückweg `--to data --apply`) und die Ursache
klären lassen. Die Tabelle bleibt; nach der Korrektur wieder umschalten und den Import wiederholen.

## Schritt 7: Kennzahlen-Job auf die Tabelle umstellen (Freigabe, Story 6.2)

Erst nach Schritt 6 ohne Abweichung, und solange `windsports-ingest` noch in beide Quellen schreibt (vor
Story 6.4). Dann enthalten Tabelle und `daten.csv` dieselben Aufrufe, und der Job muss aus beiden dieselben
Zahlen liefern (E06-REQ-32). Die Zählregeln sind für beide Quellen ein und derselbe Baustein
(`shared/src/windsports-rules.ts`).

### 7a: Vergleich CSV und Tabelle

**System:** lokaler Rechner, AWS nur lesend (`GetObject` auf `daten.csv`, `Scan` auf `windsports-events`).

```sh
npm run compare-sources -w stats -- --profile du
```

**Erwartung:** nur Summen, keine Feldwerte, zum Beispiel:

```text
Stichtag: 2027-01-02T09:00:00.000Z (beide Quellen), Mindestzahl Länder: 10
                      CSV       Tabelle   Abweichung
sessions              31234     31234     0
watches               2345      2345      0
countryCount          40        40        0
countries (gelistet)  21        21        0
countries (Liste)     gleich
since                 2019-06   2019-06   gleich
Ergebnis: gleich (Abweichung 0)
```

(Zahlen erfunden.) Exit-Code 0. Meldet das Skript eine Abweichung (Exit-Code 1), den Vergleich nach einer
Minute wiederholen: Ein Aufruf der App zwischen dem Lesen der CSV und dem Scan zählt nur in der Tabelle.
Bleibt eine Abweichung, **nicht umstellen**: Import wiederholen (Schritt 5) und die Log-Suche aus Schritt 6
(`csv append failed`) prüfen; eine Zeile, die nur in der Tabelle steht, ist so eine Abweichung. Exit-Code 2
heisst Fehler (z. B. `Fehler beim Lesen der Tabelle: RAW_TABLE_NOT_FOUND`: Schritt 3 ist nicht fertig).

Mit einer lokalen Kopie der CSV: `--file <absoluter Pfad>/daten.csv` (die Datei danach löschen).

**Rückweg:** nicht nötig, nichts verändert.

### 7b: Schalter umstellen und auf test ausrollen

**System:** lokaler Rechner, danach GitHub (Push auf `main`) und AWS über den Workflow `deploy-test`.

In `infra/lib/du-app.ts` die Zeile

```ts
export const WINDSPORTS_STATS_SOURCE: 'csv' | 'table' = 'csv';
```

auf `'table'` ändern, dann prüfen:

```sh
npm run typecheck
npm test
cd infra
npx cdk diff du-test-web --profile du
```

**Erwartung:** Tests grün. `cdk diff` zeigt in `du-test-web` nur zwei Änderungen am Job
`du-test-windsports-stats`: (1) Umgebung: `RAW_SOURCE` wird `table`, `RAW_TABLE` = `windsports-events`
kommt dazu, `RAW_BUCKET` und `RAW_KEY` fallen weg; (2) Policy der Job-Rolle: Statement
`ReadWindsportsRawData` (`s3:GetObject` auf `daten.csv`) fällt weg, Statement `ReadWindsportsEvents`
(`dynamodb:Query`, `dynamodb:Scan` auf `arn:aws:dynamodb:eu-central-1:386691060292:table/windsports-events`)
kommt dazu. Keine neue Tabelle, kein Export, kein Import, keine Änderung an `windsports-backend`. Zeigt der
Diff mehr, nicht pushen.

Dann committen und auf `main` pushen. Der Workflow `deploy-test` rollt `du-test-web` aus.

Der Schalter gilt für test und prod zugleich: Setzen Sie keinen Release-Tag (`v*`), bevor 7c und 7d auf test
bestanden sind oder der Rückweg aus 7b gepusht ist; sonst bringt jeder Release-Tag die Tabelle als Quelle nach prod.

**Rückweg:** Zeile wieder auf `'csv'` setzen und pushen; der Job liest danach wieder `daten.csv` mit den
Rechten aus Story 3.2. Das geht nur, solange `windsports-ingest` noch in `daten.csv` schreibt (vor
Story 6.4).

### 7c: Job auf test von Hand starten

**System:** AWS, Lambda `du-test-windsports-stats`, lokal mit Profil `du`.

```sh
aws lambda invoke --function-name du-test-windsports-stats --profile du out.json
cat out.json
aws logs tail /aws/lambda/du-test-windsports-stats --since 10m --profile du
rm out.json
```

**Erwartung:** `out.json` enthält nur Summen (`watches`, `sessions`, `countryCount`, `countriesListed`,
`since`, `firstFile`). `sessions` und `watches` stimmen mit der Spalte «Tabelle» aus 7a überein (oder
sind um die Aufrufe seither höher). Im Log steht `"msg":"stats written"`, ohne Feldwerte. Nach höchstens
einer Stunde (Cache) zeigt `https://test.digitaluniverse.ch/data/windsports-stats.json` dieselben Zahlen, und
die Microseite `https://test.digitaluniverse.ch/de/windsports/` zeigt das Kennzahl-Band unverändert.

Endet der Lauf mit Fehler (`out.json` mit `errorMessage`, z. B. `RAW_ACCESS_DENIED` oder
`INVALID_RESULT(sessions<90%)`), bleibt die letzte Datei stehen. Dann Rückweg aus 7b nehmen und die Ursache
klären lassen.

### 7d: Fehlertest auf test

**System:** AWS, Lambda `du-test-windsports-stats`.

```sh
aws lambda invoke --function-name du-test-windsports-stats --profile du \
  --cli-binary-format raw-in-base64-out --payload '{"rawTable":"falsch"}' out.json
cat out.json
rm out.json
```

**Erwartung:** Die CLI meldet `"FunctionError": "Unhandled"`; `out.json` enthält
`stats job failed: RAW_ACCESS_DENIED` (die Rolle darf nur `windsports-events` lesen). Die Datei
`/data/windsports-stats.json` bleibt unverändert (gleiches `generatedAt` wie nach 7c). Innerhalb einer
Stunde kommt die Mail des Alarms `du-test-windsports-stats-errors`; er geht danach von selbst auf OK.

**Rückweg:** nicht nötig.

### 7e: prod

**System:** GitHub (Release-Tag `v*`), danach AWS über den Workflow `deploy-prod`.

Erst nach bestandenem 7c und 7d: Mit dem nächsten Release-Tag rollt `deploy-prod` `du-prod-web` mit demselben Schalter aus (README
«Release to www»). Danach den Job auf prod einmal von Hand starten:

```sh
aws lambda invoke --function-name du-prod-windsports-stats --profile du out.json
cat out.json
rm out.json
```

**Erwartung:** wie 7c, für `https://www.digitaluniverse.ch/data/windsports-stats.json` und die Microseite
auf `www`.

**Rückweg:** wie 7b (Zeile auf `'csv'`), dann ein neuer Release-Tag für prod.

## Schritt 8: Admin-Auswertung prüfen (Story 6.3)

Die Seite `/admin/windsports/` kommt mit dem Push auf `main` nach test (Stacks `du-test-api` mit der Lambda
`du-test-windsports-admin` und `du-test-web` mit der Seite). Sie liest nur die Tabelle `windsports-events` und
ändert nichts an Tabelle, App, Kennzahlen-Job oder Microseite.

**Vor Schritt 3** (Tabelle gibt es noch nicht) zeigt die Seite nach dem Login den Hinweis «Tabelle fehlt
noch». Das ist erwartet und harmlos: Die Lambda antwortet 503 `raw_table_missing`, es geht kein Alarm los.
Prüfen Sie die Auswertung erst **nach Schritt 5** (Import), dann enthält die Tabelle alle Aufrufe.

### 8a: Seite auf test prüfen

**System:** Browser, `https://test.digitaluniverse.ch/admin/windsports/`, angemeldet mit dem Cognito-Benutzer
von test. Nur lesend.

1. Öffnen Sie `https://test.digitaluniverse.ch/admin/windsports/` in einem privaten Fenster. **Erwartung:**
   die Anmeldeseite «Mit Cognito anmelden»; nach Passwort und Code öffnet sich wieder `/admin/windsports/`.
2. **Erwartung:** Navigation «Bestellungen · Artikel · Kennzahlen · Windsports · Abmelden», «Windsports»
   aktiv. Kacheln Sessions, Uhren, Länder, neuester Monat; die Sessions stimmen ungefähr mit der Spalte
   «Tabelle» aus 7a überein (oder sind um die Aufrufe seither höher). Zwei Balkendiagramme «Sessions pro
   Monat» und «Uhren pro Monat» mit Monatstabelle, die Aufschlüsselung mit der Auswahl «Alle Monate» und
   einzelnen Monaten, die Weltkarte mit Punkten an den bekannten Spots. Keine
   Liste einzelner Einträge, keine Uhren-ID.
3. Netzwerkanzeige: Entwicklerwerkzeuge öffnen (F12), Reiter «Netzwerk», Seite neu laden. **Erwartung:** nur
   Anfragen an `test.digitaluniverse.ch` (darunter `/api/admin/windsports` und `/admin/windsports-world.svg`);
   während des Logins zusätzlich die Cognito-Domain
   `du-test-admin-386691060292.auth.eu-central-1.amazoncognito.com`. Kein anderer Host (keine Kacheln, keine
   Schriften, keine Bibliotheken).
4. Antwort prüfen: in der Netzwerkanzeige die Anfrage `windsports` wählen, Reiter «Antwort», mit Ctrl+F suchen.
   **Erwartung:** weder `watch_id` noch `"id"` kommen vor; Koordinaten in `points` haben höchstens
   3 Nachkommastellen (z. B. `"lat":46.455`).

### 8b: Aufruf ohne Token

**System:** lokaler Rechner, nur lesend.

```sh
curl -s -o /dev/null -w "%{http_code}\n" https://test.digitaluniverse.ch/api/admin/windsports
```

**Erwartung:** `401` (API Gateway prüft das JWT, bevor die Lambda läuft).

Optional die Logs der Lambda ansehen:

```sh
aws logs tail /aws/lambda/du-test-windsports-admin --since 30m --profile du
```

**Erwartung:** nur Start- und Endzeilen von Lambda; bei einem Fehler eine Zeile mit `msg` und `code`
(Fehlername), nie eine Koordinate, `watch_id` oder `id`.

### 8c: Release-Tag

Erst wenn 8a und 8b auf test bestanden sind, setzen Sie den nächsten Release-Tag (`v*`, README «Release to
www»); `deploy-prod` bringt Seite und Lambda nach `www`. Beachten Sie Schritt 7: Ein Release-Tag bringt
auch den Schalter `WINDSPORTS_STATS_SOURCE` nach prod. Danach auf `https://www.digitaluniverse.ch/admin/windsports/`
wie 8a prüfen (Cognito-Domain `du-prod-admin-386691060292…`) und 8b mit `www` statt `test` wiederholen.

**Rückweg:** Zeigt die Seite falsche Zahlen oder fremde Hosts, keinen Release-Tag setzen und die Ursache
klären lassen. Die Seite ändert keine Daten; auf test genügt es, sie nicht zu benutzen. Ist sie schon auf
prod, entfernt ein Revert der Story 6.3 auf `main` mit dem nächsten Release-Tag Route, Lambda und Seite;
Tabelle, App, Kennzahlen-Job und Microseite bleiben unberührt.

## Bekannte Punkte

- Die Stage `windsports` protokolliert mit `dataTraceEnabled` ganze Anfragen samt Feldwerten im
  API-Gateway-Log. Das liegt ausserhalb dieser Umstellung und bleibt unverändert; ein eigener Entscheid folgt.
- Aufrufe ohne `id` speichert `windsports-ingest` mit der id `noid-<Request-ID>` (Antwort 200), dieselbe id
  steht in der CSV-Zeile.
- Fehlende Felder speichert `windsports-ingest` leer; `windsports-data` schrieb dafür `undefined` in die CSV.
  Der Import übernimmt die Werte der CSV unverändert (auch `undefined`). Die Tabelle kann damit zwei Formen
  für «fehlt» kennen: `""` (neue Einträge) und `"undefined"` (importierte). Befund vom 2026-12-26 (nur
  Summen gelesen): `daten.csv` hat 32'890 Datenzeilen und in keiner Spalte eine leere oder eine
  `undefined`-Zelle. Der Kennzahlen-Job (Story 6.2) zählt darum weiter genau nach den Regeln aus Story 3.2:
  nur `""` nach dem Trimmen gilt als leer, `undefined` gilt als Wert, auf CSV und Tabelle gleich
  (`shared/src/windsports-rules.ts`). Mit diesem Befund ändern die zwei Formen keine Zahl. Eine eigene Regel
  für `undefined` bräuchte einen Entscheid; Notiz an Story 6.3 (Admin), die denselben Baustein nutzt.
- Scheitert das Anhängen an `daten.csv` (`csv append failed` im Log), bleibt der Eintrag in der Tabelle. Schickt
  die App dieselbe `id` noch einmal, schreibt `windsports-ingest` keine CSV-Zeile nach (Duplikat, E06-REQ-07).
  Die CSV kann dann eine Zeile weniger haben als die Tabelle; die Anzahl solcher Fälle zeigt die Log-Suche aus
  Schritt 6.
- Scheitert der erste Schreibversuch nur scheinbar (Timeout oder 500, nachdem DynamoDB den Eintrag schon
  geschrieben hat), wiederholt das AWS SDK ihn und bekommt «Eintrag existiert». `windsports-ingest` erkennt das
  an der Zahl der SDK-Versuche, schreibt `"msg":"put retried, condition failed"` ins Log und hängt die CSV-Zeile
  trotzdem an. Hat die App dieselbe `id` genau in diesem Moment ein zweites Mal geschickt, steht die `id` dann
  zweimal in der CSV; das ändert keine Zahl, weil nur die erste Zeile einer `id` zählt.
- In den wenigen Sekunden des Umschaltens können beide Lambdas `daten.csv` schreiben; `windsports-data`
  schreibt ohne Bedingung und kann dabei eine Zeile von `windsports-ingest` überschreiben. Der Eintrag in der
  Tabelle bleibt in jedem Fall.
- Das CSV-Schreiben schaltet Story 6.4 ab (`CSV_ENABLED`), frühestens am 2027-01-09 und nur, wenn der
  Abgleich aus Schritt 6 nach zwei Wochen stimmt.
- Die Weltkarte der Admin-Auswertung (Story 6.3) entsteht beim Build aus Natural Earth 1:50 Mio. (gemeinfrei,
  npm-Paket `world-atlas`): Land mit Küstenlinien, Landesgrenzen und Gradnetz in der flächentreuen Projektion
  Equal Earth, ohne Antarktis. Die Datei `/admin/windsports-world.svg` liegt auf der eigenen Domain (rund
  100 KB komprimiert); die Seite lädt nichts von fremden Servern. Ansichten «Welt» und «Europa», Zoomen mit
  Mausrad oder + und −, Verschieben durch Ziehen; die Kreise werden beim Zoomen kleiner, damit nahe Spots
  getrennt sichtbar werden. Die Länderzuordnung des Kennzahlen-Jobs nutzt weiter `@rapideditor/country-coder`.
- Die Aufschlüsselung «Uhrenmodell» zeigt Gerätenamen (z. B. «fēnix 8 Pro») statt der Teilenummer, die die
  App sendet (`006-B4631-00`). Die Namen stammen aus der Geräteliste des Connect-IQ-Stores
  (`https://apps.garmin.com/api/appsLibraryExternalServices/api/asw/deviceTypes`, öffentlich, von Garmin
  nicht dokumentiert) und liegen als Schnappschuss im Repository (`shared/src/garmin-devices-data.ts`); zur
  Laufzeit fragt nichts bei Garmin an. Teilenummern mit gleichem Namen werden zusammengezählt; eine
  Teilenummer, die der Schnappschuss nicht kennt, erscheint unverändert. Neue Uhren nachtragen:
  `npm run update-garmin-devices -w shared`, Diff prüfen, committen. Stand 2026-12-26: 345 Geräte, alle
  136 Teilenummern aus `daten.csv` bekannt.
- Die Admin-Auswertung zeigt Länder ohne Mindestzahl (nur nach Login sichtbar); die Mindestzahl 10 gilt nur
  für die Microseite. Einträge ohne gültiges Datum zählen in den Summen und auf der Karte, aber in keinem Monat.
