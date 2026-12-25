# Microseite Enterprise Architektur ein- und ausblenden

Diese Anleitung richtet sich an den Betreiber von digitaluniverse.ch. Sie brauchen dafür keine
Programmierkenntnisse, nur Zugang zum Repository auf GitHub mit Admin-Rechten.

## Was der Schalter bewirkt

Mit dem Schalter bestimmen Sie, ob die Microseite Enterprise Architektur auf der Website erscheint. Sie
schalten test.digitaluniverse.ch und www.digitaluniverse.ch getrennt.

| Einstellung | Was Sie auf der Website sehen |
| --- | --- |
| **ein** (`on`) | Die Seiten `/de/enterprise-architektur/` und `/en/enterprise-architecture/` sind da. Die Hauptseite zeigt drei Karten, die Karte «Enterprise Architektur» führt auf die Microseite. Die Datenschutzerklärung nennt die Seite Enterprise Architektur als Beispiel für den Kontakt per E-Mail. |
| **aus** (`off`) | Die beiden Seiten gibt es nicht (Fehlerseite 404). Die Hauptseite zeigt nur zwei Karten (Garmin-Apps und 3D-Druckteile) und erwähnt Enterprise Architektur nicht. Die Datenschutzerklärung behält den Abschnitt «Kontakt per E-Mail», aber ohne Hinweis auf die Seite Enterprise Architektur. |
| **nicht gesetzt** (Variable fehlt oder ist leer) | Standard: wie **ein**. |

Der Schalter wirkt erst mit dem nächsten Deploy, nicht sofort.

## Schritt für Schritt in GitHub

Es gibt zwei Variablen:

- `DU_EA_TEST` für test.digitaluniverse.ch
- `DU_EA_PROD` für www.digitaluniverse.ch

So legen Sie eine Variable an oder ändern sie:

1. Öffnen Sie das Repository auf GitHub.
2. Klicken Sie oben auf **Settings**.
3. Wählen Sie links **Secrets and variables** und darunter **Actions**.
4. Wechseln Sie auf den Reiter **Variables** (nicht «Secrets»).
5. Neue Variable: Klicken Sie auf **New repository variable**. Geben Sie als Name `DU_EA_TEST` oder
   `DU_EA_PROD` ein und als Wert `on` oder `off`. Klicken Sie auf **Add variable**.
6. Bestehende Variable ändern: Klicken Sie beim Namen auf das Stift-Symbol, ändern Sie den Wert auf `on`
   oder `off` und speichern Sie mit **Update variable**.
7. Zurück zum Standard (ein): Löschen Sie die Variable mit dem Papierkorb-Symbol.

Erlaubt sind nur `on`, `off` oder keine Variable. Gross- und Kleinschreibung und Leerzeichen am Rand spielen
keine Rolle (`Off` gilt als `off`).

## Danach den Deploy auslösen

**test.digitaluniverse.ch:** Jeder Push auf den Branch `main` baut und liefert test neu aus. Ohne Code-Änderung
starten Sie den Deploy von Hand: Reiter **Actions** → links den Workflow **deploy-test** wählen → rechts
**Run workflow** → Branch `main` lassen → **Run workflow**. Nehmen Sie dafür nicht «Re-run» eines alten Laufs,
sondern immer einen neuen Lauf, damit sicher der aktuelle Wert der Variable gilt.

**www.digitaluniverse.ch:** www wird nur mit einem neuen Release-Tag ausgeliefert, wie im README unter «Release
to www» beschrieben (zum Beispiel `git tag v1.0.1` und `git push origin v1.0.1`). Die Release-Sperre prüft
dabei wie immer, ob noch `PLATZHALTER` im Build steht.

Ein Lauf dauert einige Minuten. Er ist fertig, wenn er in **Actions** einen grünen Haken zeigt.

## Kontrolle im Browser

Laden Sie die Seiten neu (bei Bedarf mit Strg+F5, damit der Browser keine alte Fassung zeigt). Ersetzen Sie
`test` durch `www`, wenn Sie www prüfen.

| Adresse | bei **ein** | bei **aus** |
| --- | --- | --- |
| `https://test.digitaluniverse.ch/de/` | drei Karten, Einleitung nennt Enterprise Architektur | zwei Karten, Einleitung ohne Enterprise Architektur |
| `https://test.digitaluniverse.ch/de/enterprise-architektur/` | Microseite | Fehlerseite 404 |
| `https://test.digitaluniverse.ch/en/enterprise-architecture/` | Microseite | Fehlerseite 404 |
| `https://test.digitaluniverse.ch/enterprise-architektur/` | leitet auf die Microseite in Ihrer Sprache | leitet weiter und zeigt die Fehlerseite 404 |
| `https://test.digitaluniverse.ch/de/datenschutz/` | «Kontakt per E-Mail» mit Hinweis auf die Seite Enterprise Architektur | «Kontakt per E-Mail» ohne diesen Hinweis |

## Lokal testen

Wer das Repository auf dem eigenen Rechner hat, kann beide Fälle ohne Deploy prüfen:

In der Git Bash (oder auf Mac/Linux):

```sh
npm test                 # Standard (ein): Build und alle Tests
DU_EA=off npm test       # aus: Build und alle Tests ohne Microseite
DU_EA=off DU_STAGE=prod npm run build && npm run check:release -w site   # Release-Sperre ohne Microseite
```

In der Windows PowerShell:

```powershell
$env:DU_EA = 'off'; npm test      # aus: Build und alle Tests ohne Microseite
Remove-Item Env:DU_EA             # danach wieder Standard (ein)
```

## Häufige Fehler

- **Tippfehler im Wert:** Ein anderer Wert als `on` oder `off` (zum Beispiel `aus`, `ein`, `true`) lässt den
  Build abbrechen. Der Lauf in **Actions** wird rot, die Meldung lautet etwa
  `DU_EA="aus" is unknown: use on or off, or leave it empty (default: on).` Nichts wird ausgeliefert, die
  Website bleibt im alten Zustand. Korrigieren Sie den Wert und starten Sie einen neuen Lauf (siehe oben).
- **Release auf www bricht bei «ein» ab:** Solange die Microseite noch Platzhalter enthält (Name und Porträt
  sind als `PLATZHALTER` markiert), sperrt die Release-Sperre die Auslieferung nach www. Entweder liefern Sie
  die fehlenden Angaben nach (siehe README «Release to www»), oder Sie setzen `DU_EA_PROD` auf `off`.
- **Datenschutz-Platzhalter bleibt in beiden Fällen:** Die Aufbewahrungsfrist für Kontakt-E-Mails in der
  Datenschutzerklärung («2 Jahren (PLATZHALTER Frist bestätigen)») gehört zum Abschnitt «Kontakt per
  E-Mail». Dieser Abschnitt bleibt auch bei «aus», weil die Adresse info@digitaluniverse.ch allgemein gilt.
  Bestätigen Sie die Frist und entfernen Sie den Platzhalter, sonst sperrt er das Release auf www auch bei
  «aus».
- **Tippfehler in `DU_EA_PROD` macht auch test rot:** Der Deploy auf test baut zur Kontrolle auch die
  www-Fassung und liest dafür `DU_EA_PROD`. Ein falscher Wert dort lässt deshalb auch den Lauf **deploy-test**
  abbrechen, selbst wenn `DU_EA_TEST` stimmt. test bleibt dann im alten Zustand, bis Sie den Wert korrigieren.
- **Variable unter «Secrets» statt «Variables» angelegt:** Der Workflow liest nur Variablen. Ein Secret mit
  dem Namen `DU_EA_TEST` oder `DU_EA_PROD` hat keine Wirkung, es gilt dann der Standard (ein).
- **Änderung nicht sichtbar:** Die Variable wirkt erst mit dem nächsten Deploy. Prüfen Sie in **Actions**,
  ob ein Lauf nach Ihrer Änderung gestartet und grün beendet wurde.
