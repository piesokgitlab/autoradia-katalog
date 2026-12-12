# AutoRádiá SK – záloha zoznamu rádií

Záložná kópia `sk-radia-v1.json` pre aplikáciu AutoRádiá SK, zverejnená cez GitHub Pages
v priečinku `docs/`.

- Úloha `.github/workflows/sync.yml` beží každých 15 minút. Stiahne hlavný zoznam
  z https://www.piesok.com/sk-radia-v1.json, skontroluje ho a pri zmene ho uloží sem.
- Pri zmene príde mail (issue s prehľadom zmien, hneď zavreté). Mail príde aj vtedy, keď je
  hlavný zoznam poškodený, alebo keď je piesok.com nedostupný dlhšie ako 6 hodín a keď sa vráti.
- `state/status.json` je stav úlohy. Raz týždenne sa zapíše, aby GitHub úlohu nevypol.
- **Núdzová úprava:** keď piesok.com nejde, uprav `docs/sk-radia-v1.json` priamo tu na GitHube.
  Uloženie ho hneď zverejní. Keď sa piesok.com vráti, úloha ho opäť prepíše hlavným zoznamom,
  preto rovnakú zmenu treba urobiť aj v Správcovi rádií.
