# VO2 & Laktat Test-Lab (v167)

Modulær webapp i HTML, CSS og Vanilla JS (ES Modules) designet til den praktiske arbejdsgang i testlaboratoriet på Vejle Idrætshøjskole.

## Hurtig start (lokal udvikling, test & build)

```bash
# Installér afhængigheder (Vite)
npm install

# Start lokal udviklingsserver (http://localhost:5173)
npm run dev

# Kør automatiske fysiologi-, parser- og lagerkapacitetstests
npm run tests

# Byg optimeret produktionspakke i dist/ (inkl. PWA sw.js, manifest.json & assets/)
npm run build
```

## Automatisk GitHub Pages deployment
Projektet indeholder `.github/workflows/deploy.yml`, som automatisk kører `npm run tests` og `npm run build` og udgiver `./dist` til GitHub Pages ved push til `main` / `master`.

1. Gå til dit GitHub-repository → **Settings** → **Pages**.
2. Under **Build and deployment → Source**, vælg **GitHub Actions**.
3. Ved næste `git push` testes, bygges og deployes appen automatisk.
