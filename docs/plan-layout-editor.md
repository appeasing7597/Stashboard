# Plan 4.0: Frei anpassbare Startseite

## Ziel
Jede Vorschlagsbox lässt sich wählen, platzieren und in der Größe ändern. Alle
Empfehlungstypen aus Curator und Stashboard stehen zur Wahl. Das Discover-Banner bleibt.

## Heute
- Anpassen kann man nur an/aus und die Reihenfolge innerhalb einer festen Zone.
- Breite und Anzahl stehen fest im Code (`MODULES`).
- Stash-Box-, Radar- und Discover-Module gibt es nur im Discover-Tab.
- Das Banner hängt fest am Ende von Home.

## Neue Typen
| Typ | Quelle |
| --- | --- |
| New Arrivals (fehlt bisher) | `get_slate`, Spur `new_arrivals` |
| Performer wie … (Bibliothek) | `get_similar`, Performer |
| Performer wie … (StashDB) | `get_external_similar`, Performer |
| Zuletzt empfohlen | `get_recommendation_history` |

Dazu alle vorhandenen: Spotlight, Performer-Leiste, Radar, 8 Bibliotheks-Typen,
6 Curator-Spuren, 7 Discover-Module, 4 je Stash-Box.
Nicht dabei: Wartung und Analyse (Prune, Insights, Curate, Diagnose).

## Layoutmodell
- Raster mit 12 Spalten bleibt. Je Box: Tab (Home/Discover), an/aus, Position,
  Breite (3–12 Spalten) und Anzahl der Einträge (Grenzen je Typ). Die Höhe folgt daraus.
- Jede Box darf in jeden Tab.
- Das Banner wird ein eigenes Element auf Home: verschiebbar, ein-/ausblendbar,
  Breite wählbar, standardmäßig an und am Ende.
- Gespeichert in der Einstellung `modules`, erweitert um `tab`, `span`, `count`.
  Ein 3.x-Layout wird unverändert übernommen.

## Bedienung
Bearbeiten direkt auf der Seite („⚙ Anpassen“): Boxen ziehen, Breite am Rand
ziehen, je Box Anzahl, Tab und Entfernen, dazu „+ Box hinzufügen“ mit Katalog
(nach Quelle gruppiert, mit Beschreibung). Alle Aktionen gehen auch per Knopf
(Touch, Tastatur). Speichern, Abbrechen, Standard. Er ersetzt den heutigen Dialog.

## Schritte (je ein Commit mit Tests)
1. Layoutmodell in `stashboard-core.js` samt Übernahme alter Layouts.
2. Darstellung: Breite und Anzahl aus dem Layout; jede Box sieht in jeder Breite
   gut aus (Container Queries, auch Spotlight, Top 5, Mosaik, Charts); schmale
   Bildschirme einspaltig.
3. Jede Box in jedem Tab; Banner als Element; „Performer Hunt“-Sprünge anpassen.
4. Neue Typen mit Beschreibung beim Überfahren der Überschrift (en/de).
5. Bearbeitungsmodus und Katalog.
6. e2e-Test, README, CHANGELOG. Prüfung in echtem Stash mit Screenshots.

Branch `feature/layout-editor` (enthält den Tooltip). Release 4.0.0 erst nach Freigabe.

## Entscheidungen
Bedienung per Drag&Drop; Höhe folgt aus Breite und Anzahl; **derselbe Typ darf mehrfach mit
eigenem Filter** (Tag, Studio, Performer) vorkommen, jede Box mit eigenem Titel. Mehrfach
möglich ist jeder Typ, der sich filtern lässt.

## Später möglich, nicht enthalten
Freie Höhe, mehrere eigene Tabs.

## Stand
Schritte 1–6 umgesetzt; e2e gegen Stash 0.31.1 grün (latest_develop läuft in der CI).
