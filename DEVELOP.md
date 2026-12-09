Howto - Create your own content type
====================================

H5P.CodeQuestion is a base class (`runnable: 0`, empty `semantics.json`). It
implements all grading/runtime/UI logic, but exposes none of it to the H5P
editor itself — every subclass (H5P.PythonQuestion, H5P.SQLQuestion,
H5P.JavaQuestion, H5P.AutomataQuestion, ...) must declare its own
`semantics.json` that feeds `params.gradingSettings` in the shape this class
expects. If a subclass's semantics.json is missing a field, the corresponding
feature is silently unreachable in the editor — the JS code will work, but
authors can never configure it. This has happened before (`sortItems` and
`bySolution` existed in the base class before any subclass exposed them);
this document exists so it doesn't happen again silently.

## Grading methods

`params.gradingSettings.gradingMethod` selects the grading method. Values
the base class understands:

| Value            | Handled by                              | Needs in subclass `semantics.json`                                   |
|------------------|------------------------------------------|------------------------------------------------------------------------|
| `ioTestCases`    | `IOTester` (via `factory-tester.js`)      | `targetCode` (reference code) + a test cases list                     |
| `targetImage`    | `ImageTester`                             | `targetCode` + a target image field                                    |
| `functionTests`  | `FunctionTester`                          | `targetCode`, `functionName`, optionally `algorithmConstraints`/`algorithmTrace` |
| `bySolution`     | `TablesTester`                            | `targetCode` (reference code; its output is captured as a table and diffed against the learner's) |
| `multipleChoice` | Handled directly in `h5p-codequestion.js`, never creates a code tester | `multipleChoice: { allowMultiple, shuffleAnswers, choices: [{ text, correct }] }` |
| `sortItems`      | Handled directly in `h5p-codequestion.js`, never creates a code tester | `sortItems: { items: [{ text }] }` — correct order is the authoring order; learners see it shuffled |
| `parsons`        | Handled directly in `h5p-codequestion.js`, never creates a code tester | `parsons: { lines: [{ code, orderGroup? }] }` — correct order is the authoring order; learners see it shuffled |
| `matching`       | Handled directly in `h5p-codequestion.js`, never creates a code tester | `matching: { pairs: [{ left, right }], distractors? }` |
| `shortAnswer`    | Handled directly in `h5p-codequestion.js`, never creates a code tester | `shortAnswer: { answers: [...], tolerance?, ignoreCase?, unit?, placeholder? }` |

Any other value (including the `please_choose` placeholder, or a value with
no matching field) makes `CodeQuestion` disable grading for that attempt
(`gradingMethod` is nulled), so an unrecognized value fails silently rather
than throwing. When adding a new grading method to the base class, also add
it to `factory-tester.js`'s `testerMap` (or the direct handling in
`h5p-codequestion.js` for a non-code-tester method like `multipleChoice`/
`sortItems`), and note it in the table above.

`targetCode` is shared across `ioTestCases`/`targetImage`/`functionTests`/
`bySolution` — it's one field in the subclass semantics.json, gated with a
`showWhen` rule listing all four `gradingMethod` values. Don't add a second,
differently-named "solution" field for a new method unless it genuinely
needs different content (e.g. H5P.SQLQuestion and H5P.JavaQuestion have
their own, differently-shaped `solution`/`bySolution` wiring because their
runtimes prepare the reference output differently — check the subclass's
own `*-question.js` before assuming the shared field is enough).

## Parsons problems

`parsons-mode.js` grades an arrangement slot by slot. A slot is either one
line or a run of adjacent lines that share `orderGroup`; inside a slot the
order is free, the slot itself keeps its position. Lines are compared by
their code text, not by their id, so two textually identical lines can never
make an otherwise correct program unsolvable. Without `orderGroup` every line
is its own slot, which is the exact-order behaviour older content relies on.

`orderGroup` is authoring data the player derives slots from. It is normally
written by the editor's task assistant (`H5PEditor.CodeWidget`), which detects
runs of pure, mutually independent assignments on the same indentation and
offers to label them. `applyParsonsOrderGroups()` overwrites all labels, so
labels left over from earlier runs cannot survive a second detection. Because
one authoring order can now be one of several correct orders, the xAPI
`correctResponsesPattern` still reports the authored order; `success` comes
from the score, which accepts equivalent arrangements.

Feedback after a check marks the longest run of slots that already stand in
their authored relative order; the slots outside it have to move. Scoring
itself stays all-or-nothing: an almost-correct attempt still scores 0, it
just no longer looks completely wrong.

### Enrichment variants

Two optional settings extend a task without touching the base grading:

- `fixed: true` on a line pins it as a scaffold. It starts at its authored
  position, is not draggable, has no buttons, and nothing may cross it:
  the program is partitioned into segments between fixed lines, movable
  lines shuffle within their segment only, and zone moves land at the end of
  the segment the line belongs to. Without that invariant a line could get
  stuck on the wrong side of a fixed line, making the task unsolvable.
  `validateConfig()` warns when a fixed line carries a block label (the
  label is ignored) or when nothing movable is left.
- `distractors` is a separate list of lines that do not belong to the
  program. When configured, the program starts empty (fixed lines aside) and
  every movable line plus the distractors starts shuffled in a depot below
  the program. Learners move lines into the program via buttons or drag;
  `hasCorrectOrder()` additionally requires the program to hold exactly the
  solution lines, so a distractor inside the program or a solution line left
  in the depot fails the check. Depot feedback marks distractors green and
  solution lines red. `parsonsDepot` is persisted next to `parsonsOrder`,
  and the xAPI `choices` include the distractor ids while
  `correctResponsesPattern` stays the solution order.

Both variants compose: fixed lines give the depot variant its scaffold and
keep the insertion order sane. Content without distractors keeps the classic
reorder interaction and the old persisted state format.

### Indentation as part of the task

With `indentationTask` the authored indentation becomes the answer instead of
the given text: lines render stripped of leading whitespace and learners set
each line's indent level with indent/outdent buttons (clamped to
`maxIndentLevel`, one level past the deepest authored line, so mistakes are
possible). The level unit is the smallest positive authored indent (tabs count
as four spaces, matching the player's `tab-size: 4`); non-multiples are
rounded and warned about. Grading compares `(level, stripped code)` keys per
slot, so identical lines at different depths are no longer interchangeable.
Fixed lines keep their authored level and have no indent buttons. Indent
levels persist as `parsonsIndents` next to `parsonsOrder`/`parsonsDepot`.

### Touch dragging

HTML5 drag and drop does not fire on touchscreens, so each sortable list
(Parsons lines and sort items) also listens for pointer events: mouse
pointers are left to native DnD, touch/pen drags start after an 8px
threshold and then reuse the same reorder/zone-move logic via
`elementFromPoint` (`touch-action: pan-y` keeps vertical scrolling, the
dragged element gets `pointer-events: none` while dragging).

### Parsons xAPI extensions

The sequencing `response` is the program order. When distractors or the
indentation task are configured, the full answer additionally lands in
result extensions: `.../extension/parsons/depot` (depot order) and
`.../extension/parsons/indents` (line id to indent level).

### Exposing Parsons in subclasses

`parsons` lives in the `gradingSettings` semantics of every question type that
extends CodeQuestion (Python, SQL, Java, Automata), with a code widget in the
question's language (plain text for automata). Subclasses that normalize the
grading method themselves (AutomataQuestion) must whitelist `'parsons'` and
defer `checkAction`/`getScore`/`buildResultStatement` to CodeQuestion's form
logic, guarded with `typeof this.isParsonsQuestion === 'function'` because
hosts may serve an older cached CodeQuestion.

Add the field to any subclass that exposes `parsons`, mirror it in the
`language/*.json` files, and bump the pinned `H5P.CodeQuestion` version so
subclasses cannot run with a base class that ignores `orderGroup`.

## Didactic hints

`params.hintSettings` drives the hint cascade in `hint-cascade.js`. The
hint button stays hidden until the learner submits the first wrong answer;
afterwards each click reveals the next authored hint. The unlock flag and
the revealed count are persisted via `getState()` and reported through
these xAPI extensions:

| Extension | Meaning |
|---|---|
| `hints-revealed` | Number of hints the learner actually opened |
| `hints-unlocked` | Whether the learner had access after a wrong answer |
| `hints-total` | Number of authored hints, for normalizing usage |

All three are omitted when hints are not configured. This keeps "no hints
available", "hints locked" and "unlocked but unused" distinguishable in
learning analytics.

Every runnable subclass must expose this group in its own `semantics.json`
(and keep the editor translation files in sync, see step 3 below):

```json
{
  "name": "hintSettings",
  "type": "group",
  "fields": [
    { "name": "enableHints", "type": "boolean", "default": false },
    { "name": "hints", "type": "list", "field": { "name": "hint", "type": "text" } }
  ]
}
```

Without it, authors can never configure hints even though the base-class
code works. The same applies to `workedExampleSettings`.

A worked example only ever reveals for methods graded by a code tester.
Answer-form methods (multipleChoice, sortItems, parsons, matching,
shortAnswer) do not count failed checks — spamming the check button must not
unlock a brute-forced solution — so a worked example authored for one of them
never appears. The editor's task assistant warns about such an inert
configuration instead of silently accepting it.

## Adding a grading method / option to a subclass

1. Add the `gradingMethod` select option (`value`/`label`) in the subclass's
   `semantics.json`.
2. Add whatever fields the method needs (see table above), gated with a
   `showWhen` rule on `gradingMethod`.
3. **Update every `language/<lang>.json` in that subclass to match.** The H5P
   editor's translation overlay must have the exact same field structure
   (same groups, same list/field nesting) as `semantics.json`, just with
   translated `label`/`description`/`entity` strings — nothing else. This is
   easy to forget because the feature works fine in the default language
   without it; it only breaks for editors running in that other language.
   H5P.PythonQuestion has `tests/semantics-language.test.js`, which fails the
   build the moment `semantics.json` and `language/de.json` diverge
   structurally. If you're working on a subclass that has a `language/`
   translation (not just `language/en.json`, which mirrors `semantics.json`
   and isn't itself a translation), port that test in rather than relying on
   manual review.
4. Bump the subclass's own `library.json` `minorVersion`, and if the change
   depended on a new base-class capability, bump the pinned
   `H5P.CodeQuestion` dependency version in `preloadedDependencies` to match
   (or higher than) the CodeQuestion version that introduced it.
5. Run `npm test` in both the subclass and, if you touched CodeQuestion
   itself, in H5P.CodeQuestion — the subclass's tests mock CodeQuestion's
   internals, so a base-class behavior change can pass there while still
   breaking a subclass silently until you check.
