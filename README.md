# SimpleDataUploadToOffice

*Minimal end-to-end encrypted file upload to an office: customers pick files on their
phone or PC, only the office can decrypt them. Modified version of
[PrivateBin](https://github.com/PrivateBin/PrivateBin) – see [Credits & license](#credits--lizenz).*

Fork von [PrivateBin](https://github.com/PrivateBin/PrivateBin) (zlib-Lizenz): ein
minimalistischer, Ende-zu-Ende-verschlüsselter Datei-Upload.

* **Upload-Seite** (`/`): Dateien auswählen (Handy oder PC, auch per Drag & Drop) und
  auf „Senden“ tippen. Optional mit Nachricht.
* **Empfang** (`/?owner`): Nur der Besitzer des privaten Schlüssels sieht die
  Uploads, entschlüsselt sie im Browser und lädt sie herunter (einzeln oder als ZIP).
  Dort lassen sich auch Download-Links erstellen.
* **Download-Link** (`/?<id>#<schlüssel>`): Umgekehrte Richtung – wer den Link hat,
  kann die Dateien herunterladen. Über `public_links` steuerbar, ob auch Besucher
  Links erstellen dürfen.

## Absender, Dateitypen, Benachrichtigung

* **Name + E-Mail (Pflicht):** `[transfer] sender = "required"` (oder `optional`/`off`).
  Beides wird mit den Dateien verschlüsselt – der Server kennt den Absender nicht.
* **Dateityp-Filter:** `[transfer] allowed_types = "image,pdf,docx"` (weitere: `xlsx`,
  `pptx`, `doc`, `eml`). Geprüft wird der **Inhalt** (Magic Bytes), nicht die Endung –
  `rechnung.pdf.exe` fliegt raus. Da der Server nur verschlüsselte Daten sieht, prüft der
  Browser des Absenders vor dem Verschlüsseln und **dein Empfangs-Client nach dem
  Entschlüsseln noch einmal** (Warnung vor dem Speichern, falls jemand die Prüfung
  umgangen hat).
* **E-Mail-Benachrichtigung:** Abschnitt `[notify]` (SMTP oder PHP `mail()`). Die Mail
  enthält nur Anzahl/Größe und den Link zum Empfang – keine Namen oder Inhalte.

## Schnittstelle für Skripte

`bin/transfer-upload.mjs` (Node.js ≥ 20, keine Abhängigkeiten) verschlüsselt und lädt
Dateien genau wie die Upload-Seite hoch:

```
node bin/transfer-upload.mjs --server https://transfer.example.com/ \
     --name "Max Muster" --email max@example.com --note "Text" datei.pdf
```

Ausgabe: `{"id":"…","files":1,"bytes":…,"skipped":[]}`. Mit `--key <öffentlicher Schlüssel>`
bricht es ab, falls der Server einen anderen Schlüssel ausliefert. Die öffentlichen
Einstellungen gibt es unter `GET /?api=info`.

## E-Mail-Import (IMAP, per Cronjob)

`bin/mail-import.mjs` prüft IMAP-Postfächer und überführt eingehende Mails **von außen**
mit erlaubten Anhängen verschlüsselt in den Empfang (Absender, Betreff, Text als
Nachricht). Danach wird die Mail standardmäßig in einen **ausgeblendeten Ordner**
(`Transfer-Archiv`, nicht abonniert) verschoben – sie verschwindet aus dem Posteingang,
wird aber nicht gelöscht. Alternativ `"after": "delete"` oder `"keep"`.

1. `cfg/mail-import.sample.json` nach `cfg/mail-import.json` kopieren und ausfüllen
   (Passwörter! Am besten außerhalb des Web-Verzeichnisses ablegen und `--config` nutzen).
2. Testen: `node bin/mail-import.mjs --dry-run --verbose`
3. Cronjob (Hetzner konsoleH → Cronjob-Manager), z. B. alle 5 Minuten:
   `node /pfad/zu/transfer/bin/mail-import.mjs` (Pfad zu `node` per SSH mit `which node`).

Beim ersten Lauf werden nur **neue** Mails berücksichtigt (`"initial": "all"` für alle).
Fehlgeschlagene Mails werden bis zu 5-mal erneut versucht und dann markiert (Flagge).
Interne Absender (`internalDomains`) und Mails ohne erlaubte Anhänge bleiben unberührt.
Damit der Import nicht ausgebremst wird: `[traffic] exempted = "<IP des Servers>"`.

Hinweis: Die Absenderadresse einer Mail ist nicht überprüft (kann gefälscht sein). Und
geschäftliche Mails unterliegen ggf. Aufbewahrungspflichten (GoBD) – deshalb ist
„verschieben“ statt „löschen“ voreingestellt.

## Verschlüsselung

| Weg | Verfahren | Wer kann entschlüsseln |
| --- | --- | --- |
| Upload an Empfänger | ECDH P-256 (Einmal-Schlüssel) + HKDF-SHA-256 → AES-256-GCM | nur der Empfänger mit seinem privaten Schlüssel |
| Download-Link | zufälliger AES-256-GCM-Schlüssel im `#`-Teil der URL | jeder mit dem Link (der Server sieht den Schlüssel nie) |

* Der Browser des Uploaders erzeugt pro Upload ein Einmal-Schlüsselpaar. Der daraus
  abgeleitete AES-Schlüssel ist *nicht exportierbar* (auch JavaScript kann ihn nicht
  auslesen) und wird nach dem Upload verworfen – der Uploader kann seine Dateien
  danach selbst nicht mehr öffnen.
* Dateien werden in Blöcken (Standard 4 MiB) verschlüsselt. Der IV jedes Blocks
  enthält Datei-Nr., Block-Nr. und ein „letzter Block“-Flag, sodass Blöcke weder
  vertauscht noch abgeschnitten werden können.
* Dateinamen, Typen, Größen und Nachricht stehen in einem ebenfalls verschlüsselten
  Manifest. Der Server sieht nur Anzahl und ungefähre Größe der Dateien.
* Der private Schlüssel liegt im Empfangs-Browser als nicht exportierbarer
  `CryptoKey` in IndexedDB. Die Schlüsseldatei (Sicherung) ist optional mit
  Passwort geschützt (PBKDF2-SHA-256, 600 000 Iterationen).

**Grenzen (wie bei jeder Web-Verschlüsselung):** Wer den Server kontrolliert, könnte
manipuliertes JavaScript oder einen falschen öffentlichen Schlüssel ausliefern. HTTPS
ist Pflicht, und der Server sollte vertrauenswürdig betrieben werden.

## Einrichtung

1. Wie PrivateBin installieren (PHP ≥ 7.4, siehe [doc/Installation.md](doc/Installation.md)),
   `cfg/conf.sample.php` nach `cfg/conf.php` kopieren.
2. `https://<server>/?owner` öffnen → **Neuen Schlüssel erstellen** (am besten mit
   Passwort). Die Schlüsseldatei wird heruntergeladen – **sicher aufbewahren und
   sichern**, ohne sie lassen sich empfangene Dateien nicht mehr öffnen.
3. Die angezeigten zwei Zeilen im Abschnitt `[transfer]` von `cfg/conf.php` eintragen.
4. Fertig. Auf weiteren Geräten `?owner` öffnen → **Schlüsseldatei öffnen**.

Der Webserver muss Request-Bodies von `chunksize` + 16 Bytes erlauben
(nginx: `client_max_body_size 5m;`). Das Datenverzeichnis (`data/`) sollte nicht
öffentlich ausgeliefert werden.

## Technik

* `lib/TransferController.php` – API und Seiten (ersetzt den Paste-Controller in `index.php`)
* `lib/Data/BlobStore.php` – verschlüsselte Dateiinhalte (append-only, pro Upload ein Ordner)
* Metadaten liegen im normalen PrivateBin-Speicher (Filesystem, Datenbank, S3, GCS),
  Ablauf und Aufräumen nutzen PrivateBins Purge.
* `js/transfer-core.js` – Krypto + API-Client (ohne DOM, läuft auch in Node)
* `js/transfer.js`, `css/transfer.css`, `tpl/transfer.php` – Oberfläche (Deutsch/Englisch)
* `js/transfer-zip.js` – minimaler ZIP-Writer für „Alle herunterladen“
* `lib/Notifier.php` – Benachrichtigungs-Mail (SMTP/STARTTLS oder `mail()`)
* `bin/transfer-upload.mjs`, `bin/mail-import.mjs`, `bin/lib/` – CLI, IMAP-Client, MIME-Parser

Die übrigen PrivateBin-Dateien sind unverändert geblieben, damit sich
Upstream-Updates (`git fetch upstream`) leicht einspielen lassen. Die ursprüngliche
PrivateBin-README liegt unter [doc/PrivateBin-README.md](doc/PrivateBin-README.md).

## Tests

GitHub Actions führt bei jedem Push alle Tests aus (`.github/workflows/tests.yml`):

* **Ende-zu-Ende** (`js/test-transfer/`, nur Node.js ≥ 22 und PHP nötig, keine Pakete):
  Verschlüsselung, Upload und Entschlüsselung gegen einen echten PHP-Server, Erkennung
  manipulierter/vertauschter/abgeschnittener Blöcke, Download-Links, CLI, Mail-Import
  (mit simuliertem IMAP-/SMTP-Server) und Benachrichtigung.
  Lokal: `cd js && npm run test-transfer`
* **PHP-API** (`tst/TransferControllerTest.php`) und die übernommenen PrivateBin-Tests:
  `composer install && cd tst && ../vendor/bin/phpunit`
* **PrivateBin-JavaScript** (Mocha) und ESLint: `cd js && npm ci && npm test && npx eslint .`

## Credits & Lizenz

Dieses Projekt ist eine **veränderte Version von [PrivateBin](https://privatebin.info/)**
([GitHub](https://github.com/PrivateBin/PrivateBin)) und nicht das Original. PrivateBin
stammt von Sébastien Sauvage (ZeroBin, 2012) und den PrivateBin-Mitwirkenden – vielen
Dank! Backend-Teile (Konfiguration, Speicher-Klassen, Ablauf/Purge, Traffic-Limiter)
werden von dort übernommen.

Es gelten die Lizenzen in [LICENSE.md](LICENSE.md): PrivateBin und die eigenen
Änderungen stehen unter der **Zlib/libpng-Lizenz**, mitgelieferte Bibliotheken unter
ihren jeweiligen Lizenzen (siehe ebenda). Die Änderungen gegenüber PrivateBin sind im
Abschnitt „Technik“ aufgeführt und in der Git-Historie nachvollziehbar.
