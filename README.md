# VO2 & Laktat Test-Lab (v175)

Webapp i HTML, CSS og Vanilla JS (ES Modules) til VO2max, trappetests, laktattærskler, træningszoner og feedbackark på Vejle Idrætshøjskole.

## Kommandoer

```bash
# Installér afhængigheder (Vite)
npm install

# Start lokal udviklingsserver
npm run dev

# Kør automatiske tests
npm run tests

# Byg produktionspakke i dist/
npm run build
```

## Tags & hierarkier
* Standardadskilleren mellem over- og undergruppe er **`/`** (f.eks. `VIES Atletik/Atletik 19-20` eller `Test & Træning/Test & Træning F26`), og appen genkender også **`:`**, **`::`** og **`>`** ved indtastning og filtrering.
* Hvis du vælger et overordnet tag i filter-dropdownen (f.eks. `VIES Atletik`), matches både det præcise tag og alle underliggende tags under `VIES Atletik/...`.

## GitHub Pages deployment
Workflowet i `.github/workflows/deploy.yml` kører `npm ci`, `npm run tests` og `npm run build` og udgiver `./dist` til GitHub Pages. Vælg **Source: GitHub Actions** under repositoryets **Settings → Pages**.
