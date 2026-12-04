# SimpleVTT V02

A virtual tabletop where the game rules are data. The app has six areas: **Assets**, **Rule Sets**,
**Data Sets**, **Module Editor**, **Play** and the **Map Renderer**. A game system is written once as a Rule Set
(one JSON file); everything else reads it.

## Run it

All code, including package.json and the tests, lives in `src/`. Run from there:

```
cd src
npm install
npm run dev      # http://localhost:5173
npm test         # Rule Set engine and 5e Rule Set tests
npm run build    # production build into src/dist/
```

## Layout

| Path | What |
| --- | --- |
| `src/client/` | The React + Vite shell: the six areas (`areas/`) and the schema-driven entry form (`components/`) |
| `src/rules/` | The Rule Set engine (`ruleset.js`) and VTT Script, the small rules language (`script.js`) |
| `src/rulesets/` | Bundled Rule Sets; `dnd5e-srd-5.2/` is 5e from the SRD 5.2 |
| `src/renderer/` | The Map Renderer: plain canvas code, outside React |
| `docs/ruleset-format.md` | The Rule Set format and VTT Script |
| `src/test/` | `node --test` tests |
| `artifacts/` | Sample content (Croaker Cave maps, two character sheets, the SRD 5.2 PDF) |

## Status

First milestone: the shell with the six areas, the Rule Set format with its scripting language, and 5e
(SRD 5.2) as the first Rule Set. Data Set entries are kept in the browser until the server is built. Assets,
the Module Editor and the Play table are next.

## License of game content

The 5e Rule Set includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC,
available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0
International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.
