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

Nicht verändert werden: die Garmin-App, Pfad `/statistic`, Stage `windsports`, Authorizer `basic_auth` und
Stage-Einstellungen der API `windsports-statistics`, die Lambda `windsports-data`, die Rolle
`WebLambdaCsvFunction` und der Kennzahlen-Job (liest weiter `daten.csv` bis Story 6.2).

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

Kontrolle der Logs (keine Feldwerte, nur `recorded`, `duplicate` oder Fehlernamen):

```sh
aws logs tail /aws/lambda/windsports-ingest --since 30m --profile du
```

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

## Bekannte Punkte

- Die Stage `windsports` protokolliert mit `dataTraceEnabled` ganze Anfragen samt Feldwerten im
  API-Gateway-Log. Das liegt ausserhalb dieser Umstellung und bleibt unverändert; ein eigener Entscheid folgt.
- Aufrufe ohne `id` speichert `windsports-ingest` mit der id `noid-<Request-ID>` (Antwort 200), dieselbe id
  steht in der CSV-Zeile.
- Fehlende Felder speichert `windsports-ingest` leer; `windsports-data` schrieb dafür `undefined` in die CSV.
  Der Import übernimmt die Werte der CSV unverändert (auch `undefined`). Die Tabelle kennt damit zwei Formen
  für «fehlt»: `""` (neue Einträge) und `"undefined"` (importierte). Folge für Story 6.2 (Kennzahlen-Job) und
  6.3 (Admin): beide Formen gleich als fehlend behandeln, und für den Vergleich am Umstelltag (E06-REQ-32)
  dieselbe Regel auf CSV und Tabelle anwenden.
- Scheitert das Anhängen an `daten.csv` (`csv append failed` im Log), bleibt der Eintrag in der Tabelle. Schickt
  die App dieselbe `id` noch einmal, schreibt `windsports-ingest` keine CSV-Zeile nach (Duplikat, E06-REQ-07).
  Die CSV kann dann eine Zeile weniger haben als die Tabelle; die Anzahl solcher Fälle zeigt die Log-Suche aus
  Schritt 6.
- In den wenigen Sekunden des Umschaltens können beide Lambdas `daten.csv` schreiben; `windsports-data`
  schreibt ohne Bedingung und kann dabei eine Zeile von `windsports-ingest` überschreiben. Der Eintrag in der
  Tabelle bleibt in jedem Fall.
- Das CSV-Schreiben schaltet Story 6.4 ab (`CSV_ENABLED`), frühestens am 2027-01-09 und nur, wenn der
  Abgleich aus Schritt 6 nach zwei Wochen stimmt.
