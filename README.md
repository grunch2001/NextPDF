# NextPDF

PDFs mit Stift und Textmarker beschriften – unter Windows und Android (gemacht für das Samsung Galaxy Tab mit S Pen).
Die Anmerkungen werden **direkt in die PDF-Datei** gespeichert, aus der sie kommt. Liegt die Datei in einem
Nextcloud-Ordner, lädt der Nextcloud-Client bzw. die Nextcloud-App sie hoch; NextPDF selbst synchronisiert nichts.

## Funktionen

- Stift (4 Farben/Stärken frei wählbar), Textmarker (3), Radierer (ganze Striche oder punktgenau), Rückgängig/Wiederholen
- S Pen: zeichnet mit sehr geringer Verzögerung über einer nativen Ebene (Android 10+), Seitentaste radiert,
  „S Pen zeichnet immer“ (auch mit dem Hand-Werkzeug), Handballen-Erkennung
- Blättern und Zoomen mit Fingern, Mausrad (Strg+Rad), Touchpad; Schieberegler am rechten Rand mit Seitenanzeige
- Merkt sich pro Datei die zuletzt angesehene Stelle
- **Öffnen aus jeder App**
  - Windows: Dateizuordnung für `.pdf` („Öffnen mit → NextPDF“, als Standard-App wählbar), Ziehen & Ablegen.
    Läuft NextPDF schon, übernimmt das offene Fenster die Datei.
  - Android: „Öffnen mit → NextPDF“ aus Nextcloud, Eigene Dateien, Mail usw. (`ACTION_VIEW`/`ACTION_EDIT` für `application/pdf`)
- **Automatisches Speichern** zwei Sekunden nach der letzten Änderung, sofort beim Wechsel in den Hintergrund,
  beim Öffnen einer anderen Datei und beim Schließen (Windows: das Fenster wartet aufs Speichern)
- **Schreibgeschützte Quellen** (z. B. Mail-Anhänge, WhatsApp): beim ersten Speichern erscheint
  „Diese App erlaubt kein Speichern in die Originaldatei“ mit **Speichern unter …**; danach wird automatisch
  in die neue Datei gespeichert
- Hat eine andere App die Datei inzwischen geändert (z. B. Nextcloud hat eine neuere Version geladen),
  werden deren Anmerkungen vor dem Speichern übernommen statt überschrieben
- Passwortgeschützte PDFs werden angezeigt, aber nicht beschriftet

## Format der Anmerkungen

Striche werden als normale PDF-Ink-Annotationen mit Darstellungsstrom geschrieben – jedes PDF-Programm zeigt sie.
Zusätzlich trägt jede Annotation den Strich als JSON (Schlüssel `/NextNote`), damit er unverändert (Druck, exakte Punkte)
zurückgelesen werden kann. Das Format ist das von **NextNote**: Eine PDF, die in NextNote beschriftet wurde, lässt sich
in NextPDF weiter bearbeiten und umgekehrt. NextNotes Textfelder und Bilder bleiben unangetastet in der Datei
(NextPDF zeigt sie über pdf.js an), ebenso Anmerkungen anderer Programme. Gelöschte Striche werden als „Tombstones“
in der Datei vermerkt, damit NextNote sie beim Abgleich nicht zurückholt.

## Entwicklung

```bash
npm install
npm run dev          # Browser (Chrome: Öffnen/Speichern über die File System Access API)
npm test             # Vitest
npm run typecheck
npm run dist:win     # Windows-Installer → release/NextPDF-Setup-<version>.exe
npm run dist:android # signierte APK → release/NextPDF-<version>.apk
npm run icons        # Icons aus build-resources/icon.svg erzeugen
```

Gebaut wird unter WSL; der Windows-Installer-Schritt läuft mit einem portablen Windows-Node aus `.tools/node-win`,
die APK mit dem Android-SDK und JDK von Android Studio auf dem Windows-Host (siehe `tools/build-*.sh`).
Für die signierte APK gehören `android/keystore.properties` und der Keystore ins Verzeichnis `android/`
(beides nicht im Repository).

`tools/e2e-windows.mjs` testet die gepackte Windows-App (Öffnen per Argument, Speichern in die Datei, Übergabe an die
laufende Instanz, Schließen mit ungespeicherten Strichen).

### Aufbau

| Pfad | Inhalt |
| --- | --- |
| `src/pdf/annotate.ts` | Striche aus der PDF lesen / in die PDF schreiben (pdf-lib) |
| `src/pdf/layout.ts` | Seiten untereinander, Umrechnung Bildschirm ↔ PDF-Koordinaten (inkl. Drehung) |
| `src/state/session.ts` | Offene Datei: Öffnen, automatisches Speichern, fremde Änderungen, „Speichern unter“, zuletzt geöffnet |
| `src/state/doc.ts` | Striche und Rückgängig-Verlauf |
| `src/ink/` | Eingabe (Stift, Radierer, Scrollen, Zoomen), Strichgeometrie, native Tintenebene |
| `src/platform/` | Dateizugriff je Plattform: Windows (Pfad), Android (content://-URI), Browser |
| `electron/` | Windows: Fenster, Dateizuordnung/Einzelinstanz, Lesen/Schreiben (atomar über `~*.tmp`) |
| `android/…/NativeFilePlugin.java` | Android: Intent-Dateien, Lesen/Schreiben der URI, Schreibrecht prüfen, Systemdialoge |
| `android/…/NativeInk.java` | Android: Tintenebene mit geringer Latenz für den S Pen |

## Lizenz

AGPL-3.0-or-later
