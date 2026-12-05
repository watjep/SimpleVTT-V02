# Rule Set format (`simplevtt.ruleset/1`)

A Rule Set describes a game system as data, in one JSON file. Data Sets, modules and live play read it; none
of them contains game rules. The engine is `src/rules/ruleset.js`; the formula language is `src/rules/script.js`.
The first Rule Set is `src/rulesets/dnd5e-srd-5.2/ruleset.json`.

A Rule Set is checked when it loads: every enum, type and kind reference must exist, and every formula must
parse and use only names it can see. All problems are listed at once (`RuleSetError.problems`).

## Top level

| Key | What it holds |
| --- | --- |
| `format` | Always `"simplevtt.ruleset/1"` |
| `id`, `name`, `version` | Identity. `id` is lower case (`dnd5e-srd-5.2`); modules name the Rule Set they need by id and version |
| `description` | One paragraph for the Rule Sets area |
| `license` | `{name, url, source, attribution}`; the attribution is shown wherever the Rule Set is in use |
| `enums` | Closed lists of choices |
| `tables` | Lookup data |
| `functions` | Named formulas every other formula can call |
| `types` | Reusable field shapes |
| `kinds` | The kinds of thing a Data Set holds |
| `rolls` | Named rolls and the dice they make |
| `actions` | What tokens do at the table: attack, force a save, take damage, heal |
| `clock` | `{roundSeconds, start}`: seconds in a round of a fight (6), and the time a game starts at (28800 = 08:00 on day 1) |
| `dice` | The quick dice buttons at the table: a list of `{label, formula}` (5e: 1d20, Adv `2d20kh1`, Dis `2d20kl1`...). Plain dice when left out |
| `imports` | How outside formats map onto kinds (`imports.foundry` for Foundry VTT modules, `imports.pdfForm` for filled-in PDF forms such as character sheets) |

## Enums

```json
"skill": { "label": "Skill", "values": [ { "id": "stealth", "name": "Stealth", "ability": "dex" } ] }
```

Each value has an `id` and usually a `name`; any other keys are facts formulas can read:
`enums.skill.stealth.ability` is `"dex"`.

## Tables

```json
"xpThresholds": { "label": "XP for each level", "data": [0, 300, 900] }
```

Any JSON. Formulas read them as `tables.xpThresholds[2]`.

## Functions

```json
"mod": { "params": ["score"], "description": "Ability modifier", "body": "floor((score - 10) / 2)" }
```

A function sees its parameters, the builtins, `enums`, `tables` and the other functions (so they may call each
other, with a depth limit). It does not see any entry.

## Fields and types

Every field is an object with a `type` and optional `label`, `default`, `help`, `optional` (may be null) and
`required` (text and dice may not be empty).

| Type | Extra keys | Value |
| --- | --- | --- |
| `text` | `max`, `long` (a text area) | string |
| `int`, `number` | `min`, `max` | number |
| `bool` | | true or false |
| `enum` | `enum` (an enum id) or `values` | the chosen id |
| `dice` | | dice notation such as `1d8+2` |
| `list` | `of` (a field), `max` | list |
| `object` | `fields` | record of the named fields |
| `record` | `keys` (an enum id), `of` (a field) | record with one value per enum value (six ability scores) |
| `ref` | `kind` | id of a Data Set entry |
| `asset` | `accept` | id of an asset |
| a name from `types` | any of the type's keys, to override | as that type |

## Kinds

```json
"character": {
  "label": "Character", "plural": "Characters", "title": "name", "token": true,
  "fields":  { "name": { "type": "text", "required": true }, "abilities": { "type": "abilityScores" } },
  "derived": { "mods": { "label": "Ability modifiers", "format": "signed", "formula": "mapValues(abilities, s => mod(s))" } },
  "checks":  [ { "when": "...", "require": "hp.current <= hp.max", "message": "Current HP ({hp.current}) is above max", "path": "hp.current" } ]
}
```

- `fields` are what is stored. Forms are made from them.
- `derived` values are never stored; they are worked out from the fields when shown. A derived formula sees the
  entry's fields and the other derived values by name (worked out on first use; a value that depends on itself is
  an error), plus `self` (the whole entry). `format: "signed"` shows numbers as +2 / −1.
- `checks` must hold before an entry is saved. `when` (optional) limits a check to some entries; `message` may
  hold `{formula}` placeholders; `path` names the field the message belongs to.
- `title` names the field used as the entry's name; `token: true` marks kinds that can stand on a map.
- `combat` (token kinds that fight): `{initiative, tiebreak, speed}`. `initiative` names the roll a token makes
  for initiative; `tiebreak` is a formula over the entry that orders tokens with the same initiative (higher
  first); `speed` is a formula giving how many feet the token moves in a turn. In a fight a Player moves their
  token only on its turn and no further than its speed (squares counted with diagonals as one); the GM moves
  freely. After the last token's turn a new round starts, the clock moves on `clock.roundSeconds`, and effects
  lose a round. Moving the clock on outside a fight runs effects down by the whole rounds that pass.
- `vision` (token kinds): `{darkvision}`, a formula giving how far the token sees without light, in feet (5e:
  a character's Darkvision field; a monster's `numberAfter(senses, 'darkvision')`). With vision on at the table,
  a Player sees only what their tokens see: walls block sight, and on a dark map only lights and darkvision show.
  `vision` may also have `light: {bright, dim, color}`, formulas for the light the token carries (radii in feet,
  color `#rrggbb` or null). It lights the map around the token at the table and counts for what Players see; a
  hidden token's light is left out for Players. 5e: a Light source field (None, Candle, Torch, Lamp, Hooded
  Lantern, Light, Daylight or Custom with its own radii) and a Light color on character and monster sheets.
- `area` (any kind): a formula giving the area an entry covers on a map, `{shape, size, width}` with shape one of
  `circle`, `cone`, `line`, `square` and sizes in feet (radius, length or side; a line's width), or null. At the
  table, entries of such kinds (5e: spells with an area of effect) fill in the Areas card.
- `players: true` lets players make and change their own entries of the kind; `shared: true` lets everyone read
  every entry of it (catalogs such as weapons and spells, so players can pick them).
- A `ref` field (`{"type": "ref", "kind": "weapon"}`) holds the id of another entry. Derived values see the
  entry it names (its fields plus `id` and `title`), so a character's attacks come from the weapons it holds.

### Live state

`state` lists what changes on a token during play, apart from the Data Set entry (which stays as written):

```json
"state": {
  "hp":         { "type": "int", "label": "HP", "min": 0, "initial": "hp.current", "cap": "hp.max", "bar": true },
  "conditions": { "type": "list", "of": { "type": "enum", "enum": "condition" }, "initial": "conditions" }
}
```

Each field is a field spec plus `initial` (a formula over the entry, giving the value when the token is placed or
reset) and `cap` (optional, a formula giving the most it can be). `bar: true` marks the field drawn as a bar over the
token. Numbers are clamped to `min` and the cap. The GM sees every token's state; players see their own tokens'.
A list field marked `"effects": "<kind>"` holds effects made from entries of that kind (5e: `effect`). The table
treats its items generically: `rounds` counts down when the GM ends a round and the item ends at 0;
`concentration` with `by` (the token that made it) means a token keeps up one such effect at a time, so starting a
different one ends the old (the same one again adds a target); `aura` (feet) with `affects` (`allies`, `enemies` or
`all`, allies being tokens of the same kind) puts the effect on every token that close too. Actions see those as
`actor.auras` and `target.auras`. Everyone sees a token's markers (its effects, and the values of state lists of
enum values, coloured by the enum value's `color`) and its auras; only the GM and the owner see its state.

A record of numbers (5e's spell slots used, by slot level) may have a record as its cap; Play shows one box per key
whose cap is above 0.

## Rolls

```json
"savingThrow": {
  "label": "Saving throw", "kinds": ["character", "monster"],
  "params": { "ability": { "type": "enum", "enum": "ability" }, "mode": { "type": "enum", "enum": "rollMode", "roller": true } },
  "formula": "d20(mode) + saves[ability]"
}
```

The formula gives dice (or a number). It sees the params, and the names that every kind in `kinds` has.

At the table the GM can ask tokens for any roll whose `kinds` include a token kind (a GM request): the GM fixes
some params (such as `ability`) and an optional DC; each token's owner picks the params marked `"roller": true`
(such as `mode`). A roll succeeds when its total is at least the DC. A roller param left at its default is not
named in the log (a plain roll reads "Ability check (Strength)", not "(Strength, Normal)").

## Actions

```json
"attack": {
  "label": "Attack", "kinds": ["character", "monster"], "target": true,
  "params": {
    "attack": { "type": "choice", "label": "Attack", "options": "map(actor.attacks, a => a.name)" },
    "mode":   { "type": "enum", "enum": "rollMode" }
  },
  "formula": "let a = ...; let hit = roll(d20(mode) + a.toHit); { text: ..., rolls: [{label: 'Attack', roll: hit}], changes: [{to: 'target', set: {hp: ...}}] }"
}
```

An action is what a token does at the table. Its formula sees `actor` and, when `target` is true, `target`: each is
the token's entry (refs resolved) with its derived values, plus `name`, `state` and `max`. It also sees its params.
A `choice` param offers the values its `options` formula gives for the actor (a list of names, or of `{id, name}`).

The formula gives `{text, rolls, changes}`: `text` for the roll log, `rolls` as `[{label, roll}]` with each dice
roll, and `changes` as `[{to: "actor" | "target", set: {field: value}}]`. The server applies the changes to the
tokens' state (clamped as above) and logs the action. An action with a hidden token is logged for the GM only.
A formula can refuse with `error('message')` (no spell slots left); the player sees the message and nothing changes.
A token can target itself.

5e's conditions carry `mods` on their enum values, and effect entries list `mods` of their own: each says which
rolls it changes (`attack`, `attacked`, `save`, `check`, `ac`), how (`advantage`, `disadvantage`, `fail`, or a
`bonus` in dice), and optionally for which abilities. The functions `modsOn`, `rollModeWith`, `fxBonus`,
`autoFails` and `acOf` turn them into roll modes and bonuses, which `attack`, `cast` and `forceSave` use. A spell
with an `effect` puts it on its target on a hit, a failed save, or always when it has neither.

5e's actions: `attack` (weapon attacks a character holds, and a monster's attacks), `cast` (a prepared spell or
cantrip: spell attack or saving throw, damage, healing, extra dice for a higher slot, cantrip dice at levels 5, 11
and 17, and a spell slot used), `forceSave`, `takeDamage`, `heal` and `tempHp`.

## Catalogs

A Rule Set can bring ready-made Data Set entries: each `catalogs/<name>.json` file next to `ruleset.json` is one
catalog, `{name, description, license, entries}`, where each entry is `{kind, data}`. In the Data Sets area a GM
sees each catalog with how many of its entries are already there, and **Add to the Data Set** adds the missing
ones in the file's order. Entries are matched by kind and title, so one the GM already has (or changed) is left as
it is, and adding a catalog twice adds nothing. A ref field in a catalog names its entry by title rather than id
(a spell's `"effect": "Blessed"`), so put the entries refs point at earlier in the file. The 5e Rule Set's
`catalogs/srd-spells.json` holds the 339 SRD 5.2 spells (damage and healing, saves and spell attacks, areas,
higher-level dice) and the 119 effects they put on their targets. `catalogs/srd-gear.json` holds the 38 SRD weapons and 13
armors (with the Shield). `catalogs/srd-classes.json` holds the 12 SRD classes with their features, class table columns and SRD subclass. `catalogs/srd-monsters.json` holds the 329 SRD monsters and animals; each feature's attack
bonus, save DC and ability, damage and extra damage of other types were read from its stat block text. The list of
each kind a catalog holds also shows an **Import <catalog name>** button for it, and once every entry is there a
**Reimport** button, which puts the catalog's version back over each of its entries (same ids, so tokens and refs
still work; the GM's changes to them are lost, and entries the GM made are not touched).

A kind's `list` sets how the Data Sets list can be ordered and narrowed: `"list": { "sort": ["cr"], "filter": ["creatureType"] }`
adds sorting by those fields (enum fields sort in the enum's order) besides the title, and a filter for each enum field.

## Class rules (5e)

A character's class rows can name a Class entry (`class`, a ref). The 5e Rule Set then works out from it: hit dice,
spellcaster level and Pact Magic, saving throws (the first class's), the spellcasting ability (unless the sheet sets
one), max HP at the average per level, proficiencies (the first class's, then each multiclass's), the class table
columns at the character's level, and the class and subclass features reached. A derived value with `"hidden": true`
is used by formulas but not shown on the sheet.

A class feature (`classFeature` type) can say what it does at the table with `use`: `selfEffect` puts its `effect`
entry on the character (Rage; a `column` such as "Rage Damage" adds that bonus to damage, only for attacks with
`bonusAbilities`), `heal` rolls its `dice` or `column`, plus the class level with `addLevel` (Second Wind), and
`attackDice` offers its dice as an addition to an attack's damage (Sneak Attack from the "Sneak Attack" column).
`attacks` sets the attacks per Attack action (Extra Attack). The action **Use a class feature** runs `selfEffect`
and `heal` features; the attack action's **Add to the damage** picks an `attackDice` one. Effects can give
`resistances`, and an effect modifier `on: "damage"` adds to damage rolls.

### Filling in a sheet when an entry is picked (`onPick`)

A kind can list `onPick` rules: when a ref field they name gets an entry picked in Data Sets, the sheet fills in.

```json
"onPick": [
  { "path": "classes.*.class", "byName": "name",
    "formula": "{ row: { name: picked.name, hitDie: picked.hitDie }, saveProficiencies: (if index == 0 then mapValues(saveProficiencies, (p, a) => has(picked.saves, a)) else saveProficiencies) }",
    "then": "{ hp: { max: maxHpByClass, current: maxHpByClass, temp: hp.temp } }" }
]
```

`path` names the ref (`*` for each list item). `formula` runs in the entry's scope plus `picked` (the picked
entry's data), `row` (the object holding the ref) and `index` (its place in the list); it returns fields to set,
and `row` to merge into the holder. `then` runs afterwards on the filled-in sheet, so it can use derived values, and
returns more fields to set. With `byName`, a ref left empty beside a field of that name that matches an entry's
title (a class row that says "Fighter") is linked to that entry when the sheet is opened.

### Sheet layout, choices, point buy and following fields

- `layout` (on a kind): rows of columns of field names, `[{ "columns": [["name", "player"], ["classes"]] }]`, with
  optional `widths` per row (`[1, 2]`). Fields the layout leaves out follow underneath. The 5e character puts its
  identity on the left and Classes upper right, then ability scores, saves and skills in one column.
- `options` (on a top-level text field): a formula giving the texts to choose from, worked out on the sheet with
  its refs resolved (a species' lineages).
- `rows: true` (on a record field) lists its parts one per line; `shows: ["scores", "mods"]` puts those derived
  values beside each part (signed when the derived value has `"format": "signed"`).
- `pointBuy` (on a record of numbers): `{ "points": 27, "costs": { "8": 0, ..., "15": 9 } }` gives the field a
  point-buy editor (with a switch to type scores in instead).
- `hidden: true` (on a field) keeps the field's value (imports fill it, `byName` links by it) but leaves it off
  the form. The 5e character keeps the plain species, background and class names this way.
- `follow` (on a kind): `[{ "field": "hp.max", "formula": "maxHpByClass" }]`. While a field holds its formula's
  value, edits keep it up to date; once someone types another value, it stays.

## Species, backgrounds and feats (5e)

A character links a Species entry (`speciesEntry`), a Background entry (`backgroundEntry`) and Feats (`feats`), each
beside a plain name for sheets without an entry. A species gives darkvision, speed, size, resistances, extra Hit
Points per level, traits by character level (a trait with `use: selfEffect` can be used at the table, like Large
Form) and effects that are always on (Gnomish Cunning). Its `options` are the lineage, ancestry or legacy choices,
each with its own resistances, darkvision, speed or effect. A background lists the three abilities it can increase
(the sheet's `abilityBoosts`, +2/+1 or +1/+1/+1 on top of the point-buy `abilities`; derived `scores` are the
result), two skills and its Origin feat. A feat with `initiativePb` adds the Proficiency Bonus to Initiative
(Alert). Effects from the species, its option and the feats are on the token when it is placed.

## Imports

A Rule Set says how content from other tools becomes its entries, so importers stay free of any game system.
`imports.foundry` maps the Actors and Items of a Foundry VTT module:

```json
"imports": {
  "foundry": {
    "systems": ["dnd5e"],
    "documents": [
      { "from": "Actor", "label": "NPC", "when": "doc.type == 'npc'", "kind": "monster",
        "fields": { "name": "doc.name", "ac": "system.attributes.ac.flat ?? 10", "cr": "fvttCr(system.details.cr)" } }
    ]
  }
}
```

`systems` lists the Foundry game systems the rules are written for (the importer warns when a module is for
another). Each document rule has `from` (`Actor` or `Item`), an optional `when` formula, the `kind` to make and a
formula per field. The first rule that matches a document wins; documents no rule matches are skipped. Formulas
see the Rule Set's own names plus:

| Name | What |
| --- | --- |
| `doc` | The Foundry document as stored (embedded items are inside it) |
| `system` | `doc.system` (or `doc.data` in modules from before Foundry v10) |
| `items` | The document's embedded items, a list |
| `markdown(html)` | Foundry HTML as story Markdown, with enrichers such as `@UUID[...]{Label}` and `[[/r 1d6]]` resolved |
| `image(path)` | The asset id an image of the module was stored as, or null |

A formula that fails, or a value that does not fit its field, leaves that field at its default; the import
report lists what did not come across. Long text is shortened to the field's limit. Scenes and Journal Entries
need no rules: they always become maps and story pages.

`imports.pdfForm` maps a filled-in PDF form, such as a D&D Beyond character sheet, onto an entry. The browser
reads the form's fields (the PDF is not uploaded) and **Import sheet…** in the Data Sets area opens the entry
unsaved, so it can be checked before Save. The only `from` is `Sheet`; give each rule a `label` (the button's
tooltip and the error for a PDF no rule takes name it) and a `when` that recognises the form. Formulas see the
Rule Set's own names plus:

| Name | What |
| --- | --- |
| `doc` | The fields, a list of `{name, value, n, page, top, bottom, left, right, order}` |
| `field(name)` | A field's text, trimmed; names match in any case with runs of spaces as one. `''` when there is none |
| `fieldsLike(pattern)` | The filled-in fields whose names match a pattern where `#` is a number and `#?` an optional one (`'Wpn Name #?'` matches "Wpn Name" and "Wpn Name 2"), in number order; `n` is that number, or null |
| `headingAbove(field, headings)` | Of `headings` (fields), the one nearest above a field on its page and in its column; else the last one before it in the form |
| `intOf(text)` | The first whole number in a text (`"30 ft."` gives 30, `"1,000"` 1000), or null |
| `joinText(texts)` | Text a form split over several fields joined back |
| `sections(text)` | `=== HEADING ===` sections: `[{heading, text}]` |
| `outline(text)` | Named items: `* Name • Source` lines start one, `=== HEADING ===` starts a group: `[{group, name, source, text}]` |
| `entryNamed(kind, name)` | The id of the Data Set entry of that kind with that name (any case), or null, for ref fields |

The 5e Rule Set's rule reads D&D Beyond's 2024 character sheet: classes, abilities, saves, skills, hit points,
speed, initiative, weapons and spells found in the Data Set, features (attacks that are not Data Set weapons
become features with their attack bonus and damage) and notes (proficiencies, languages, equipment, coins and
spells not in the Data Set). Armor Class is kept as heavy armor with the sheet's AC as its base, and the notes
say to set the armor worn.

## VTT Script

The language of every `body`, `formula`, `when`, `require` and message placeholder.

- Values: numbers, `'text'` or `"text"`, `true`, `false`, `null`, lists `[1, 2]`, records `{a: 1}`, dice
  (`2d6`, `1d20 + 3`, `2d20kh1` keeps the highest one, `2d20kl1` the lowest) and functions (`x => x * 2`,
  `(a, b) => a + b`).
- Operators: `+ - * / %`, `< <= > >= == !=`, `and or not` (also `&& || !`), `a ?? b` (b when a is null),
  `if c then a else b`, `c ? a : b`, `a.b`, `a[b]`, `f(x)`. `let x = 1; x + 1` names a value. `#` starts a comment.
- Dice arithmetic: `1d8 + 3` adds to the modifier, `1d8 + 1d6` joins dice, `(1d8 + 3) * 2` doubles the dice only
  (a critical hit).
- Builtins: `floor ceil round abs min max clamp`, `len keys values has`, `map filter find any all count sum flat` (`sum` adds dice too; `flat` joins a list of lists),
  `mapValues record seq join text number numberAfter signed typeOf error`, for text `lower upper trim split replace slice firstDice` (`firstDice('Hit: 5 (1d6 + 2) slashing')` is `'1d6 + 2'`, or null)
  (`split(t, sep)` trims each part, `split(t)` splits at spaces; `replace` swaps every copy of a plain text; `slice` takes
  text or a list, negative counts from the end), and for dice `asDice roll average highest lowest dice`.
- Scripts are sandboxed: they see only these names, read only own properties of plain data, and stop with an
  error after too many steps or nested calls.

The Rule Sets area has a script console to try formulas against a loaded Rule Set.
