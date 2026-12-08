# VO2 & Laktat Test-Lab (v12)

Modulær webapp i HTML, CSS og Vanilla JS (ES Modules) designet til den praktiske arbejdsgang i testlaboratoriet:

1. **Opret/vælg udøver hurtigt i topbaren:** Skriv blot udøverens navn (f.eks. `Mingus`) i søgeboksen øverst og tryk Enter (eller klik `+ Opret ny udøver`).
2. **Vælg testprotokol (`🏃 Løb` / `🚴 Cykling`):** Marker med det samme om det er en **Trappetest til Max** (viser `ModDmax`), en **Submax trappetest med cutoff** (skjuler `ModDmax`) eller en **Max Rampetest / 5-min All-Out**.
3. **Fane 1 — Data & Innocor:** Upload Innocor CSV-filen (understøtter både `CPET_MIX_Data.csv` med direkte puls/energi-kolonner og klassiske Innocor-eksporter). Udfylder automatisk fødselsdato, køn, teoretisk maxpuls, testdagens vægt & højde, miljødata, og finder automatisk trinnene lige før hver laktatpause (samt højeste 30s Max-VO2). Tast dine laktatnotater fra papiret ind.
4. **Fane 2 — Kurver & Tærskelanalyse:** Visuel tærskelanalyse med laktat/puls-kurve, Wasserman (`VE/VO2`, `VE/VCO2`, `RQ`), fedt/kulhydrat-forbrænding (`kcal/min`), `HR & VO2` samt `VE & Rf`. Hurtigtabel med `Bsln + 0.5 (LT1)`, `Bsln + 1.0`, `Bsln + 1.5 (LT2)`, `Bsln + 2.0` og 3.-gradspolynomium `ModDmax (kun ved max)` + steady-state (`CV% VO2 < 5%`) og VO2max-kriterier.
5. **Fane 3 — Træningszoner:** Farvekodede 5-zone og 3-zone tabeller med puls, hastighed/watt, pace (`min/km`) og RPE.
6. **Fane 4 — Overblik & Feedbackark (PDF / Foto):** Stramt, komplet feedbackark med testdata-tabel, maksimale & submaksimale nøgletal, de 3 grafer og de farvede zonetabeller — klar til foto, PNG-download eller A4 PDF-print.

## Start på lokal server
```bash
python3 -m http.server 8080
```
Åbn `http://localhost:8080` i din browser.

## Import fra Innocor (.xls / .xlsx) & Google Sheets
- **Direkte Excel-upload (`.xls` / `.xlsx`):** Appen læser nu rå Innocor Excel-arbejdsbøger direkte (finder automatisk `Data`-fanen med `t/s`, `VO2/mL/min`, `HR/bpm`, stamdata og miljødata — inkl. træk-og-slip).
- **Google Sheets hurtig-indsæt (`Ctrl+C` → `Ctrl+V`):** Hvis filen allerede er konverteret til et Google Sheet i Drev, åbner du blot `Data`-fanen i Google Sheets, trykker `Ctrl+A` og `Ctrl+C`, klikker **Indsæt fra Google Sheets (Ctrl+V)** i appen og trykker `Ctrl+V` — så importeres det hele øjeblikkeligt uden login eller API-rettigheder.
