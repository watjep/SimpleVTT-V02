# SimpleVTT V02

A virtual tabletop where the game rules are data. The app has six areas: **Assets**, **Rule Sets**,
**Data Sets**, **Module Editor**, **Play** and the **Map Renderer**. A game system is written once as a Rule Set
(one JSON file); everything else reads it.

## Run it

All code, including package.json and the tests, lives in `src/`. Run from there:

```
cd src
npm install
npm run dev      # API server on :3000 plus Vite on http://localhost:5173
npm test         # Rule Set engine, 5e Rule Set and server tests
npm start        # build into src/dist/ and serve everything on http://localhost:3000
```

The server needs Node 22.13 or later (it uses the built-in `node:sqlite`) and has no npm dependencies. It keeps
its database and uploaded files in `data/` at the repo root (git ignores it); set `VTT_DATA` to use another
folder and `PORT` for another port. Make an account, then make a game: whoever makes a game is its GM, and a GM
of any game can use Assets, Data Sets and the Module Editor for the whole server. Players join with the game's
name and password.

Assets: the library starts with the folders Maps, Tokens, Handouts and Others. Click a file to select it, or drag a box over files on empty space (Ctrl or Shift adds to the selection). Ctrl-click
to add or remove one, Shift-click to select a range (Ctrl+A selects all). Drag the selection onto a folder to move
it there, and press Delete to delete it (after a confirm). Drop files from your computer on the page to upload.

## Layout

| Path | What |
| --- | --- |
| `src/client/` | The React + Vite shell: the six areas (`areas/`) and the schema-driven entry form (`components/`) |
| `src/rules/` | The Rule Set engine (`ruleset.js`) and VTT Script, the small rules language (`script.js`) |
| `src/rulesets/` | Bundled Rule Sets; `dnd5e-srd-5.2/` is 5e from the SRD 5.2, `twin-sixes/` a small original game |
| `src/server/` | The Node server: accounts, games, the asset library, Data Sets, modules and the live table over WebSocket |
| `src/shared/` | Code both sides use, such as the module format (`module-format.js`) |
| `src/renderer/` | The Map Renderer: plain canvas code, outside React |
| `docs/ruleset-format.md` | The Rule Set format and VTT Script |
| `src/server/foundry/` | The Foundry VTT importer: ZIP, LevelDB and NeDB readers, and the mapping to maps and story |
| `src/test/` | `node --test` tests; `fixtures/goblin-hollow/` is a small Foundry module made by `fixtures/make-goblin-hollow.mjs` |
| `artifacts/` | Sample content (Croaker Cave maps, two character sheets, the SRD 5.2 PDF) |

## Status

Done: the shell with the six areas, the Rule Set format with VTT Script, 5e (SRD 5.2) as the first Rule Set,
and, moved over from V01 onto the new shell, the server with accounts and games, the asset library (folders,
uploads checked by content, "Open to Players" folders), Data Sets stored on the server, the Module Editor (maps
with Player and GM images, grid, hot spots, token placements, story pages) and the Play table (show a module
map, tokens linked to Data Set entries, rolls from the Rule Set, dice log, secret GM rolls, pings, hot spots).

Foundry VTT import: in the Module Editor, **Import Foundry…** takes a module's ZIP. It reads the compendium
packs (LevelDB from Foundry v11 on, and older NeDB `.db` files, Adventures included) and turns Scenes into maps
(background image, grid, notes as hot spots, tokens), Journal Entries into story pages, and Actors and Items into
Data Set entries through the Rule Set's `imports.foundry` rules (5e maps the dnd5e system's NPCs, characters,
weapons, armor, spells and gear; an NPC's weapons, attacks, saves and damaging spells come with their attack bonus,
save DC and damage, so the table can roll them). Walls, doors and lights come with each map. Roll Tables become module roll tables and Playlists
become playlists, with their sound files. Images and sounds go into a new Assets folder. Macros and card decks
are not imported.

Roll tables and sounds: a module can hold roll tables (a formula such as 1d6 and results by range, edited as lines
like "1-2: A goblin patrol") and playlists of sounds from the Assets. At the table the GM rolls a module's table
(openly or secretly) and the result goes to the dice log, and plays or stops sounds, which every player hears with
their own volume slider.

Actions as data: tokens keep live state (hit points, temporary HP, conditions) that the Rule Set describes, with
an HP bar on the map. Pick a token and the Rule Set's actions appear: attack a target with a weapon the
character holds, cast a spell the character has prepared (spell attack or save, damage or healing, higher
slots, spell slots tracked on the token), force a save with a monster's effect, take damage (resistances and
temporary HP apply), heal. Conditions and effects change rolls: Poisoned gives Disadvantage, Bless adds
1d4, Paralyzed fails Strength and Dexterity saves, a +2 AC effect raises AC. Effects are Data Set entries; the GM
adds them to tokens or spells put them on their targets. They count down when the GM ends a round, concentration
ends the caster's previous effect, and auras reach nearby tokens. The map shows markers and aura circles.
The server rolls, applies the result and logs every roll. Data Set forms pick linked entries and assets from lists.

Fights and time: the GM starts a fight with the tokens on the map; the GM's tokens roll initiative at once and
Players roll their own. The tracker shows the order, the round and how far the active token has moved; a Player
moves only on their turn and only as far as their speed. Each new round moves the game clock on 6 seconds and
runs effects down; outside fights the GM moves the clock on by rounds, minutes or hours.

GM requests and handouts: the GM asks tokens for any roll the Rule Set has (a Dexterity save, a Perception
check) with an optional DC, a secret DC and secret results. Each token's owner rolls it from a prompt and picks
their own roll mode; the GM rolls for the rest. The log shows who succeeded. The GM also shares story pages and
files (images, sounds, PDFs) as handouts; every Player can read them, even from folders Players can't open.

Fog of war: the GM turns fog on for the map on show and reveals it by hand (click a cell or drag a rectangle)
or a hot spot's area at a time, and can cover areas again. Players see unrevealed parts as black and are not sent
the tokens and hot spots under the fog; their own tokens always show. The GM sees the fog as a dark tint.
With vision on, the Players' characters reveal what they see as they explore, and places explored but out of
sight now are drawn darkened (how dark is set in the Map effects dialog, the lightning button by the clock).
The Player map image itself is still sent whole.

Walls, doors and light: in the Module Editor the GM draws walls (click corner to corner), marks some as doors,
places lights (bright and dim radius in feet) and marks a map as dark; Foundry imports bring a scene's walls,
doors, lights and darkness along. At the table, with Vision on, Players see only what their own tokens see:
walls and closed doors block sight and moves, and on a dark map only lights and darkvision (from the Rule Set)
show anything. Anyone can click a door they see to open or close it. Players are not sent tokens or hot spots
their tokens can't see; the GM sees everything with walls, doors and lights drawn on top.

Areas, auras, weather and shadows: anyone at the table can put an area on the map (circle, cone, line or
square, with a size in feet, a color and a label), or take one from a spell's area of effect; each area lists the
tokens in it. Auras glow softly and stop at walls. Lights can be colored. Tokens cast a soft shadow. The GM sets
the weather over the map: rain, snow, fog, or ash and embers, light to heavy.

A second Rule Set, Twin Sixes, proves the core isn't 5e-shaped. It is a small original 2d6 game (CC0): heroes
have four stats (Might, Grace, Wits, Heart) that add up to at most 4, roll 2d6 + a stat, and read the total as a band (10+ a
clean hit, 7 to 9 a hit at a cost, 6 or less a miss). An edge rolls 3d6 and keeps the best two, a snag the worst
two. Heroes and threats track harm and conditions (shaken, pinned, inspired, out); gear and powers are shared
entries, and powers can have an area. It runs on the same table, fights, GM requests and areas as 5e, with no
code of its own: everything is in `src/rulesets/twin-sixes/ruleset.json`.

Import text: in the Module Editor, Import text… makes a module from a paste, a webpage (fetched by the server, public
sites only) or a PDF (read in the browser with pdf.js, two-column pages included). Without AI, headings split the text
into story pages. With AI, Claude (Opus 5.5) sorts the text into chapters and rooms, lists each room's creatures with
their state and count, and reads stat blocks into entries of the Rule Set's creature kinds (any token kind that isn't a
Player's, so 5e monsters or Twin Sixes threats). The rules it works by:

- Nothing is sent before the GM confirms the estimated and greatest cost. Claude gets no tools and answers in a fixed
  JSON format; the document is treated as content, never as instructions.
- Every answer is checked: blocks that don't exist, creatures their room doesn't name, kinds neither the room nor its
  chapter names, and counts the text doesn't give are dropped and listed for the GM. No text is lost or repeated
  (anything unclaimed goes on an "Unsorted text" page).
- Page text is always copied from the source, never written by Claude. Stat blocks are the one place Claude writes
  data; they are marked to check, with any number that isn't in the stat block's text listed.
- AI import is on only when the server's environment has `ANTHROPIC_API_KEY`. Spending has a monthly limit for the
  whole server (`VTT_AI_MONTHLY_USD`, $10 by default); before a call the server sets aside the most it can cost, so
  two imports at once can't pass it, and afterwards keeps only the cost Anthropic reports.

Pictures: a webpage's pictures (fetched by the server, public sites only) and a PDF's (drawn out of it in the browser)
are offered in the preview, each as a Battle map, a picture only, or skipped. A picture and its "player" version
(a file named `…-player`, or a "View Player Version" link after it) become one map's GM and Player images; big
pictures start as Battle maps; icons and dividers are left out. Kept pictures go into a new Asset Library folder named
after the module. With AI, **Read grids and labels with AI…** sends the chosen maps (as copies Claude takes without
resizing, after the GM confirms the pictures and the cost) and Claude reads each map's square grid and the room labels
printed on it. The browser then finds the grid lines in the picture's own pixels, starting from Claude's estimate
(`src/shared/grid-refine.js`, from V01), and a label that starts exactly one page's title ("C1" for "C1. Entrance")
becomes a hot spot that opens that page; the creatures counted on that page get hidden tokens around it, linked to
their stat block or Data Set entry. A map with no Player version is flagged (Players would see its labels), and a pair
whose two versions differ in size uses the Player version for both, with nothing placed on it.

Catalogs: a Rule Set can bring ready-made entries. In the Data Sets area a GM adds a catalog with one button; the
5e Rule Set brings the 339 SRD 5.2 spells and the effects they put on their targets, the 38 SRD weapons and 13
armors, the 12 SRD classes (features by level, class table columns and the SRD subclass), and the 329 SRD monsters and animals (each list also has an **Import** button, such as Import SRD 5.2
monsters on the Monsters list). Monster attacks, breath weapons and other saves come with their bonus, DC and damage,
so the table rolls them; a hit or failed save also gives the feature's conditions (Prone, Grappled) and effect,
a charge ("moved 20+ feet straight toward it") is its own attack with the extra damage, and a save a hit forces is
its own save. Monster spellcasting stays as text. Entries already there (by name)
are kept. A spell that deals two damage types (Flame Strike, Ice Storm) rolls and applies each through the target's
resistances.

Import sheet: in the Data Sets area, Import sheet… on a kind whose Rule Set has `imports.pdfForm` rules reads a
filled-in PDF form in the browser (the PDF is not uploaded) and opens the entry unsaved, to check before Save. The 5e
Rule Set reads D&D Beyond character sheets: weapons and spells found in the Data Set become links to those entries,
other attacks become features with their attack bonus and damage, the armor worn is worked out from the equipment
and the sheet's Armor Class (Shield and magic bonus too), and the rest goes to the notes. The mapping is all
in the Rule Set (see `docs/ruleset-format.md`); `src/test/fixtures/ddb-*.json` are the fields of two real exports.

## License of game content

The 5e Rule Set includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC,
available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0
International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.

Twin Sixes is original to SimpleVTT and dedicated to the public domain (CC0 1.0).
