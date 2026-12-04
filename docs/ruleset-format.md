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

## Rolls

```json
"savingThrow": {
  "label": "Saving throw", "kinds": ["character", "monster"],
  "params": { "ability": { "type": "enum", "enum": "ability" }, "mode": { "type": "enum", "enum": "rollMode" } },
  "formula": "d20(mode) + saves[ability]"
}
```

The formula gives dice (or a number). It sees the params, and the names that every kind in `kinds` has.

## VTT Script

The language of every `body`, `formula`, `when`, `require` and message placeholder.

- Values: numbers, `'text'` or `"text"`, `true`, `false`, `null`, lists `[1, 2]`, records `{a: 1}`, dice
  (`2d6`, `1d20 + 3`, `2d20kh1` keeps the highest one, `2d20kl1` the lowest) and functions (`x => x * 2`,
  `(a, b) => a + b`).
- Operators: `+ - * / %`, `< <= > >= == !=`, `and or not` (also `&& || !`), `a ?? b` (b when a is null),
  `if c then a else b`, `c ? a : b`, `a.b`, `a[b]`, `f(x)`. `let x = 1; x + 1` names a value. `#` starts a comment.
- Dice arithmetic: `1d8 + 3` adds to the modifier, `1d8 + 1d6` joins dice, `(1d8 + 3) * 2` doubles the dice only
  (a critical hit).
- Builtins: `floor ceil round abs min max clamp`, `len keys values has`, `map filter find any all count sum`,
  `mapValues record seq join text number signed typeOf error`, and for dice `asDice roll average highest lowest dice`.
- Scripts are sandboxed: they see only these names, read only own properties of plain data, and stop with an
  error after too many steps or nested calls.

The Rule Sets area has a script console to try formulas against a loaded Rule Set.
