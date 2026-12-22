<div align="center">

# 🚋 BetterDPMB (je to AI slop)

**Živá mapa brněnské MHD (DPMB & IDS JMK) v reálném čase s 60 FPS animací, přichycením šalin na skutečné OSM koleje, modely vozidel, výlukami a historickými statistikami zpoždění.**

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.5%20%2F%2024-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.21-000000?logo=express&logoColor=white)
![WebSocket](https://img.shields.io/badge/Realtime-WebSocket%20%2B%20SSE-0ea5e9)
![SQLite](https://img.shields.io/badge/Database-node%3Asqlite-003B57?logo=sqlite&logoColor=white)
![MapLibre GL](https://img.shields.io/badge/Map-MapLibre%20GL%204.7-396CB2?logo=maplibre&logoColor=white)
![GTFS-RT](https://img.shields.io/badge/Feed-KORDIS%20GTFS--RT-d40000)

[Ukázky](#-ukázky-aplikace) • [Funkce](#-hlavní-funkce) • [Architektura](#-architektura-a-tok-dat) • [Spuštění](#-rychlé-spuštění) • [API](#-api-a-realtime-endpointy) • [Nasazení](#-nasazení-na-server)

</div>

---

## 📸 Ukázky aplikace

### 🎨 Klasický režim (DPMB) — filtr Šalin & detail vozu
Barevný podklad **Carto Voyager**, zvýrazněné tramvajové tratě, živá poloha 142 šalin (z celkových 992 vozidel IDS JMK), průběh spoje, pásmo, bezbariérovost, platba kartou, přeprava kol a ilustrace vozu **VARIO LFR.E (#1531)** uzamčeného přímo na kolejích.

![BetterDPMB – Klasický režim s detailem šaliny](docs/screenshots/classic-theme.jpg)

### 📰 Brutal režim (Neo-Brutalist) — spřažená souprava & živý jízdní řád
Podklad **OpenStreetMap**, spodní dokovací lišta, detail spřažené soupravy **VARIO LF2R.E + VARIO LFR.E (#1109 + vlečňák)** na lince **12** a boční panel s živým jízdním řádem, pásmy (`Z100`/`Z101`) a aktuálním zpožděním u každé zastávky.

![BetterDPMB – Brutal režim s živým jízdním řádem](docs/screenshots/brutal-theme.jpg)

---

## ✨ Hlavní funkce

| Oblast | Co aplikace umí |
|---|---|
| 🛰️ **Živá poloha vozidel** | Aggregator stahuje GTFS-RT z `kordis-jmk.cz` (s automatickým fallbackem na `content.idsjmk.cz`) každých **1,5 s** a distribuuje ho klientům přes **WebSocket** (a fallback přes **SSE** `/api/stream`). |
| 🎞️ **60 FPS animace & Dead Reckoning** | Plynulý pohyb vozů mezi aktualizacemi z GPS na straně klienta (`public/js/kinematics.js`) včetně vyhlazování azimutu a rychlosti. |
| 🛤️ **Přesné OSM koleje & Track Snapping** | Stahuje reálnou geometrii `railway=tram` z OpenStreetMap přes Overpass API (fallback na GIS Brno `Tram_trate`), vyhlazuje ji Chaikinovým algoritmem a staví směrový graf kolejí. Tramvaje se drží přímo na kolejích. |
| 🚋 **Katalog vozového parku** | Automatické rozpoznání modelu vozu, evidenčního čísla, odhadu spřažených souprav (např. `LF2 + vlečňák`), kapacity, délky, dopravce, nízkopodlažnosti, platby kartou a přepravy kol. Všechny ilustrace (`public/images/fleet/*.webp`) jsou lokálně v repozitáři. |
| 🕒 **Jízdní řády & živé odjezdy** | Kompletní jízdní řád zvoleného spoje s aktuálním zpožděním, označením pásma (`Z100`, `Z101`…), odkazem na oficiální `jrbrno.cz` a živou tabulí odjezdů ze zastávek. |
| ⚠️ **Výluky a mimořádné události** | Každé 3 minuty parsuje `dpmb.cz/zmeny-v-doprave`, automaticky geokóduje místa podle zastávek a orientačních bodů a zobrazuje aktivní mimořádnosti, plánované výluky i archiv na mapě i v panelu. |
| 📊 **Statistiky zpoždění (SQLite)** | Vestavěný `node:sqlite` ukládá naměřená zpoždění při průjezdech zastávkami do `cache/dpmb-stats.sqlite` (s automatickým mazáním starých vzorků podle `SQLITE_RETENTION_DAYS`). |
| 📈 **Grafy, analytika & heatmapa** | Rozdělení zpoždění a rychlostí, složení flotily šalin, průměrné rychlosti podle druhu dopravy, nejrychlejší vozy, hodinový profil vypravení a heatmapa zpoždění přímo na mapě. |
| 🎨 **4 UI styly × 5 mapových podkladů** | Přepínání vzhledů **Klasický**, **SCADA**, **Brutal** a **Minimal** + podkladů **Barevná (Carto Voyager)**, **OSM**, **Světlá (Positron)**, **Satelitní (ArcGIS)** a **Tmavá (Dark Matter)**. |

---

## 🏗️ Architektura a tok dat

Server funguje jako **jednotný centrální agregátor** — i když aplikaci otevře 1000 uživatelů současně, externí zdroje (KORDIS, DPMB, Overpass) se stahují vždy jen **1× za interval** pro všechny klienty.

```mermaid
flowchart LR
    subgraph EXT["Externí zdroje dat"]
        RT["KORDIS GTFS-RT<br/>(každých 1,5 s)"]
        GTFS["KORDIS GTFS ZIP<br/>(každých 24 h)"]
        OSM["Overpass API / GIS Brno<br/>(každých 7 dní)"]
        DPMB["dpmb.cz/zmeny-v-doprave<br/>(každé 3 min)"]
    end

    subgraph SRV["Node.js backend (server.js)"]
        POLL["Realtime Aggregator<br/>gtfs-realtime-bindings"]
        PARSER["GTFS & Rail Graph Parser<br/>adm-zip + csv-parse"]
        DISR["Disruption Parser<br/>& Geocoder"]
        CACHE[("cache/<br/>JSON / ZIP / HTML")]
        DB[("node:sqlite<br/>dpmb-stats.sqlite")]
        API["Express REST API<br/>+ WebSocket + SSE"]
    end

    subgraph CLIENT["Prohlížeč (public/)"]
        MAP["MapLibre GL 4.7<br/>+ Turf.js"]
        KIN["60 FPS Kinematics<br/>& Track Snapping"]
        UI["HUD, Detail vozu,<br/>4 UI styly, Grafy"]
    end

    RT --> POLL
    GTFS --> PARSER
    OSM --> PARSER
    DPMB --> DISR

    PARSER --> CACHE
    DISR --> CACHE
    POLL --> DB
    POLL --> API
    PARSER --> API
    DISR --> API
    DB --> API

    API -->|"WebSocket / SSE"| KIN
    API -->|"REST /api/*"| UI
    KIN --> MAP
    UI --> MAP
```

### Průběh startu serveru
Po spuštění `node server.js` začne server okamžitě naslouchat na portu `PORT` (výchozí `3000`). V prvních sekundách může mapa ukazovat `0` vozidel, než se na pozadí načte statický GTFS a tramvajová síť z cache (nebo stáhne při prvním spuštění) a proběhne první polling GTFS-RT.

---

## 📁 Struktura projektu

```text
BetterDPMB/
├── server.js                  # Vstupní bod: HTTP, Express, WebSocket, plánovače
├── package.json
├── docs/
│   └── screenshots/           # Ukázky UI pro README
├── public/
│   ├── index.html             # Hlavní aplikace a HUD panely
│   ├── style.css              # Styly včetně 4 vizuálních témat
│   ├── app.js                 # Mapa, vrstvy, WS/SSE klient, panely, grafy
│   ├── js/
│   │   ├── constants.js       # Konfigurace podkladů a konstant
│   │   ├── geometry.js        # Geometrické výpočty
│   │   ├── kinematics.js      # 60 FPS dead reckoning & interpolace
│   │   ├── prefs.js           # Uživatelské preference (localStorage)
│   │   ├── sanitize.js        # Bezpečná sanitizace HTML / URL
│   │   └── sprites.js         # Kreslení ikon vozidel na canvas
│   └── images/fleet/          # Lokální WebP ilustrace vozového parku (32 typů)
├── src/server/
│   ├── config.js              # Konfigurace, URL feedů, env loader (.env)
│   ├── db.js                  # node:sqlite databáze statistik zpoždění
│   ├── disruptions.js         # Scraping, parsování a geokódování výluk z dpmb.cz
│   ├── fleet.js               # Klasifikace typů vozidel a souprav
│   ├── fleet.json             # Katalog modelů, kapacit a orientačních bodů
│   ├── geo.js                 # Haversine, Chaikin smoothing, graf kolejí
│   ├── gtfs.js                # Stahování a parsování statického GTFS
│   ├── rails.js               # Stažení a cache tramvajových kolejí (OSM / GIS)
│   ├── realtime.js            # GTFS-RT polling, výpočet zpoždění, broadcast
│   ├── routes.js              # Express REST API a SSE endpoint
│   └── stopQueries.js         # Jízdní řády spojů a detaily zastávek
└── cache/                     # Vytváří se automaticky za běhu (v .gitignore)
```

---

## 🚀 Rychlé spuštění

### Požadavky
- **Node.js `>= 22.5`** (doporučeno **Node.js 24**, kvůli vestavěnému modulu `node:sqlite`)
- Připojení k internetu pro první stažení GTFS dat, kolejí a živého feedu

### Instalace a start

```bash
git clone https://github.com/trosecnik13/BetterDPMB.git
cd BetterDPMB
npm install
npm start
```

Aplikace poběží na `http://localhost:3000`.

> **Tip:** První spuštění stáhne statický GTFS (`gtfs.zip`, ~9 MB) a tramvajové koleje z Overpass API a uloží je do složky `cache/`. Každý další start je díky tomu výrazně rychlejší.

---

## ⚙️ Proměnné prostředí

Konfiguraci lze předat přes environment proměnné nebo lokální soubor `.env` (ten je v `.gitignore`):

| Proměnná | Výchozí hodnota | Popis |
|---|---|---|
| `PORT` | `3000` | Port, na kterém běží HTTP a WebSocket server. |
| `ADMIN_TOKEN` | *(prázdné)* | Volitelný token pro ochranu mazání statistik (`DELETE /api/stats/stops*`). **Pro veřejné nasazení jej určitě nastav** (jinak může statistiky smazat kdokoli). Token se předává v hlavičce `x-admin-token` nebo `Authorization: Bearer <token>`. |
| `SQLITE_RETENTION_DAYS` | `30` | Počet dní, po které se v `stop_delay_samples` uchovávají jednotlivé vzorky zpoždění. |

---

## 🔌 API a realtime endpointy

| Metoda | Endpoint | Popis |
|---|---|---|
| `WS` | `/` | Hlavní WebSocket stream s kompletním snapshotem poloh vozidel při každé aktualizaci feedu. |
| `GET` | `/api/stream` | SSE (Server-Sent Events) fallback pro živé aktualizace vozidel. |
| `GET` | `/api/status` | Stav GTFS, počty tras/spojů/zastávek/vozidel a stav posledního GTFS-RT pollingu. |
| `GET` | `/api/vehicles` | Poslední JSON snapshot všech aktivních vozidel. |
| `GET` | `/api/shapes` | GeoJSON všech tras linek (podporuje `ETag` a `gzip`). |
| `GET` | `/api/shapes/:shapeId` | GeoJSON konkrétní trasy podle `shapeId`. |
| `GET` | `/api/tram-tracks` | Vyhlazená GeoJSON vrstva tramvajových kolejí z OSM (podporuje `ETag` a `gzip`). |
| `GET` | `/api/stops?mode=tram\|all` | GeoJSON zastávek včetně průměrného zpoždění ze SQLite. |
| `GET` | `/api/trips/:tripId/timetable` | Plánovaný a odhadovaný jízdní řád konkrétního spoje. |
| `GET` | `/api/stats/stops?mode=tram\|all&q=` | Přehled historických statistik zpoždění zastávek. |
| `GET` | `/api/stats/stops/:stopId` | Detail zastávky, živé odjezdy, přestupy a nedávné vzorky zpoždění. |
| `DELETE` | `/api/stats/stops` | Smaže všechny statistiky z DB (chráněno `ADMIN_TOKEN`). |
| `DELETE` | `/api/stats/stops/:stopId` | Smaže statistiky jedné zastávky (chráněno `ADMIN_TOKEN`). |
| `GET` | `/api/analytics` | Agregovaná analytika provozu, složení flotily, hodinový profil a nejrychlejší vozy. |
| `GET` | `/api/disruptions` | Aktivní mimořádné události, plánované výluky a archiv z `dpmb.cz`. |

---

## 🌐 Nasazení na server

Protože **BetterDPMB** běží jako trvalý Node.js proces s WebSocket/SSE, lokální `node:sqlite` databází a diskovou složkou `cache/`, **nelze jej hostovat čistě jako statický web** (např. samotné Cloudflare Pages bez backendu).

Doporučený způsob nasazení:
- Spustit `npm start` na **VPS** nebo Node.js hostingu (např. **Oracle Cloud Always Free**, **Hetzner**, **Railway**, **Fly.io** či **Render** s persistent diskem) s **Node.js 24**.
- Připojit trvalé úložiště pro složku `cache/`, aby zůstaly zachovány statistiky v `dpmb-stats.sqlite`.
- Nastavit `ADMIN_TOKEN` na silné náhodné heslo.
- Volitelně dát před server **Cloudflare** (DNS, HTTPS a proxy ochrana).

### Chování při vyšším provozu (např. 1000 uživatelů)
- **Zátěž na KORDIS / DPMB / Overpass je konstantní** — data stahuje pouze server 1× za interval, nikoli prohlížeče jednotlivých uživatelů.
- **Obrázky vozového parku** jsou uloženy lokálně v `public/images/fleet/`.
- Při velkém počtu současně připojených klientů je hlavním limitem odchozí šířka pásma (egress) a CPU tvého serveru kvůli rozesílání JSON snapshotů přes WebSocket/SSE.
- Z externích služeb prohlížeč přímo načítá pouze mapové dlaždice (výchozí Carto Voyager; při volbě `OSM` pamatuj na přísnější limity `tile.openstreetmap.org`), MapLibre/Turf z `unpkg.com` a fonty z Google Fonts.

---

## 🙏 Zdroje dat a použité technologie

- **KORDIS JMK / IDS JMK** — statický GTFS a živý GTFS-RT feed
- **Dopravní podnik města Brna (DPMB)** — informace o výlukách a podklady vozového parku
- **OpenStreetMap & Overpass API** — přesná geometrie tramvajových kolejí
- **data.brno.cz (GIS Brno)** — záložní zdroj tramvajových tratí (`Tram_trate`)
- **MapLibre GL JS**, **Turf.js**, **CARTO**, **ArcGIS World Imagery**

---

<div align="center">
  Vytvořeno pro fanoušky brněnské MHD 🚋 • Neoficiální projekt, data pochází z veřejných zdrojů KORDIS JMK, DPMB a OSM.
</div>
