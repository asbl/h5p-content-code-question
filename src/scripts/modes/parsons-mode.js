import { getCodeQuestionL10nValue, tCodeQuestion } from '../services/codequestion-l10n';
import { clearExplanation, normalizeExplanation, showExplanation } from './explanation';

/**
 * Compares two lists of code lines as multisets, i.e. ignoring their order.
 * @param {string[]} left Code lines.
 * @param {string[]} right Code lines.
 * @returns {boolean} True when both contain the same lines the same number of times.
 */
function sameCodeMultiset(left, right) {
  if (left.length !== right.length) {
    return false;
  }

  return [...left].sort().join('\u0000') === [...right].sort().join('\u0000');
}

/**
 * Longest strictly increasing run over the matched authored slot indexes.
 *
 * Slots outside the run have to move; slots inside it already stand in their
 * authored relative order and count as correct even when their absolute
 * position is off. Positional comparison alone would paint a rotation of the
 * whole program red although moving a single line fixes it.
 * @param {Array<number|null>} matched Authored slot index per displayed slot.
 * @returns {Set<number>} Displayed slot indexes inside the longest run.
 */
function increasingSlotRun(matched) {
  const runs = [];
  const previous = [];
  let best = -1;

  matched.forEach((value, index) => {
    runs.push(1);
    previous.push(-1);

    if (value === null) {
      return;
    }

    for (let candidate = 0; candidate < index; candidate += 1) {
      if (matched[candidate] === null || matched[candidate] >= value) {
        continue;
      }
      if (runs[candidate] + 1 > runs[index]) {
        runs[index] = runs[candidate] + 1;
        previous[index] = candidate;
      }
    }

    if (best === -1 || runs[index] > runs[best]) {
      best = index;
    }
  });

  const run = new Set();
  for (let index = best; index !== -1; index = previous[index]) {
    run.add(index);
  }

  return run;
}

/**
 * Owns configuration, state, scoring and DOM rendering/interaction for the
 * drag-and-drop Parsons grading method. Learners reorder shuffled code lines
 * (indentation preserved) into the authored correct order. `question` is the
 * owning CodeQuestion instance, used for shared cross-cutting concerns
 * (l10n, markdown rendering).
 *
 * Two optional variants extend the base task:
 * - Fixed lines (`fixed` per line) are a scaffold: they are pre-placed in the
 *   program, cannot be moved and no other line may cross them, so movable
 *   lines stay within the segment they belong to.
 * - Distractors (`distractors` list) are extra lines that do not belong to
 *   the program. They start in a separate "unused lines" depot (together
 *   with all movable solution lines), and scoring requires the program to
 *   hold exactly the solution lines.
 */
export default class ParsonsMode {
  constructor(question, rawSettings = {}, previousOrder, previousDepot, previousIndents) {
    this.question = question;
    this.settings = this.normalizeSettings(rawSettings);
    this.indentationTask = this.settings.indentationTask;
    this.indentUnit = this.computeIndentUnit();
    this.settings.lines.forEach((line) => {
      line.indentLevel = this.indentLevelOf(line.code);
    });
    // Learners may over-indent by one level so mistakes are possible.
    this.maxIndentLevel = Math.max(0, ...this.settings.lines.map((line) => line.indentLevel)) + 1;
    this.slots = this.buildSlots(this.settings.lines);
    this.codeById = new Map(
      [...this.settings.lines, ...this.settings.distractors].map((line) => [line.id, line.code]),
    );
    this.strippedById = new Map(
      [...this.settings.lines, ...this.settings.distractors].map((line) => [line.id, line.stripped]),
    );
    this.distractorIds = new Set(this.settings.distractors.map((line) => line.id));
    this.slotIndexByLineId = new Map();
    this.slots.forEach((slot, index) => {
      slot.ids.forEach((lineId) => this.slotIndexByLineId.set(lineId, index));
    });
    const placement = this.normalizeOrder(previousOrder, previousDepot);
    this.currentParsonsOrder = placement.program;
    this.currentDepotOrder = placement.depot;
    this.currentIndents = this.normalizeIndents(previousIndents);
    this.validateConfig();

    this.parsonsStatusElement = null;
    this.parsonsListElement = null;
    this.parsonsDepotListElement = null;
    this.parsonsItemElements = null;
    this.parsonsFieldset = null;
    this.draggedParsonsItemId = null;
    this.pointerDrag = null;
    this.pointerDragCleanup = null;
  }

  normalizeSettings(settings = {}) {
    const rawLines = Array.isArray(settings.lines) ? settings.lines : [];
    const lines = rawLines
      .map((line, index) => {
        // Moodle's H5P validator stores plain text fields HTML-escaped (e.g. `>` as
        // `&gt;`); decode so the code is shown and graded as authored.
        const code = typeof line?.code === 'string'
          ? this.question.getDecodedCode(line.code).replace(/\r\n/g, '\n')
          : '';

        return {
          id: `line_${index}`,
          code,
          // Without leading whitespace: the display text when learners set the
          // indentation themselves (`indentationTask`).
          stripped: code.replace(/^[ \t]+/, ''),
          // Lines that share a block label may appear in any order. The editor's
          // task assistant sets the label; authors normally never touch it.
          group: typeof line?.orderGroup === 'string' && line.orderGroup.trim() !== ''
            ? line.orderGroup.trim()
            : null,
          // Scaffold lines are pinned in place; learners cannot move them.
          fixed: line?.fixed === true,
        };
      })
      .filter((line) => line.code.trim() !== '');

    const rawDistractors = Array.isArray(settings.distractors) ? settings.distractors : [];
    const distractors = rawDistractors
      .map((line, index) => {
        const code = typeof line?.code === 'string'
          ? this.question.getDecodedCode(line.code).replace(/\r\n/g, '\n')
          : '';

        return {
          id: `distractor_${index}`,
          code,
          stripped: code.replace(/^[ \t]+/, ''),
        };
      })
      .filter((line) => line.code.trim() !== '');

    return {
      lines,
      distractors,
      explanation: normalizeExplanation(settings.explanation),
      indentationTask: settings.indentationTask === true,
    };
  }

  /**
   * Number of leading whitespace characters with tabs expanded to four
   * spaces, matching the player's `tab-size: 4`.
   * @param {string} code Code line.
   * @returns {number} Expanded indent width.
   */
  expandIndent(code) {
    return (String(code).match(/^[ \t]*/)?.[0] ?? '').replace(/\t/g, '    ').length;
  }

  /**
   * Smallest positive authored indent, used as one indentation level. Falls
   * back to four spaces when no line is indented.
   * @returns {number} Indent unit in expanded spaces.
   */
  computeIndentUnit() {
    let unit = 0;
    this.settings.lines.forEach((line) => {
      const expanded = this.expandIndent(line.code);
      if (expanded > 0 && (unit === 0 || expanded < unit)) {
        unit = expanded;
      }
    });

    return unit > 0 ? unit : 4;
  }

  /**
   * Authored indentation level of a code line in units of `indentUnit`.
   * @param {string} code Code line.
   * @returns {number} Indent level.
   */
  indentLevelOf(code) {
    const expanded = this.expandIndent(code);
    return this.indentUnit > 0 ? Math.round(expanded / this.indentUnit) : 0;
  }

  /**
   * Comparison key of an authored line: code text in the default mode, or
   * indent level plus stripped code when learners set the indentation.
   * @param {object} line Normalized line.
   * @returns {string} Comparison key.
   */
  lineKey(line) {
    return this.indentationTask
      ? `${line.indentLevel}\u0000${line.stripped}`
      : line.code;
  }

  /**
   * Comparison key of a line in the learner's current arrangement.
   * @param {string} lineId Line id.
   * @returns {string} Comparison key.
   */
  currentLineKey(lineId) {
    if (!this.indentationTask) {
      return this.codeById.get(lineId);
    }

    const level = this.currentIndents.get(lineId) ?? 0;
    return `${level}\u0000${this.strippedById.get(lineId)}`;
  }

  /**
   * Restores persisted indent levels when they cover the current line set
   * with in-range integers; otherwise every movable line starts at level 0
   * and fixed scaffold lines at their authored level.
   * @param {object} previousIndents Persisted line id to level map.
   * @returns {Map<string, number>} Current indent levels.
   */
  normalizeIndents(previousIndents) {
    const result = new Map();
    [...this.settings.lines, ...this.settings.distractors].forEach((line) => {
      result.set(line.id, this.isFixedLine(line.id) ? line.indentLevel : 0);
    });

    if (previousIndents && typeof previousIndents === 'object') {
      result.forEach((_value, lineId) => {
        if (this.isFixedLine(lineId)) {
          return;
        }
        const stored = previousIndents[lineId];
        if (Number.isInteger(stored) && stored >= 0 && stored <= this.maxIndentLevel) {
          result.set(lineId, stored);
        }
      });
    }

    return result;
  }

  /**
   * Splits the authored lines into slots: either a single line or a run of
   * lines sharing a block label. A slot keeps its position, its members may be
   * arranged freely. Without labels every line is its own slot, which is the
   * exact-order behaviour of tasks authored before blocks existed.
   * @param {Array<object>} lines Normalized lines in authored order.
   * @returns {Array<object>} Slots with their ids, code lines and fixed flag.
   */
  buildSlots(lines) {
    const slots = [];

    lines.forEach((line) => {
      const previous = slots[slots.length - 1];
      if (line.group !== null && previous && previous.group === line.group) {
        previous.ids.push(line.id);
        previous.codes.push(line.code);
        previous.keys.push(this.lineKey(line));
        return;
      }

      slots.push({
        group: line.group,
        ids: [line.id],
        codes: [line.code],
        keys: [this.lineKey(line)],
        fixed: line.fixed && line.group === null,
      });
    });

    return slots;
  }

  /**
   * Shuffles slots for the initial display order and on retry. Slots keep
   * their members together, the members themselves are shuffled too, so a
   * block is not revealed by keeping its authored internal order. Fixed
   * slots stay pinned; movable slots are only shuffled within their segment
   * (the run of positions between two fixed slots), because lines can never
   * cross a fixed line. A shuffle that equals the authored order is
   * discarded, so the task never starts solved.
   * @param {string[]} lineIds Line ids to shuffle.
   * @returns {string[]} A new, shuffled array of line ids.
   */
  buildDisplayOrder(lineIds) {
    if (lineIds.length < 2) {
      return [...lineIds];
    }

    const displayableIds = new Set(lineIds);
    const solved = this.getCorrectLineIds().join('\u0000');

    const build = () => {
      const segments = [];
      let movable = [];

      this.slots.forEach((slot) => {
        const block = slot.ids.filter((lineId) => displayableIds.has(lineId));
        if (block.length === 0) {
          return;
        }

        if (slot.fixed) {
          if (movable.length > 0) {
            segments.push(movable);
            movable = [];
          }
          segments.push([block]);
          return;
        }

        movable.push(block);
      });
      if (movable.length > 0) {
        segments.push(movable);
      }

      const order = [];
      segments.forEach((segment) => {
        order.push(...this.shuffleList(segment).flatMap((block) => this.shuffleList(block)));
      });
      return order;
    };

    let order = build();
    // Handing out the solved arrangement would trivialize the task, which is
    // likely for few lines (every second shuffle of two lines). Distinct line
    // ids always allow a different arrangement, so the loop terminates.
    for (let attempt = 0; attempt < 20 && order.join('\u0000') === solved; attempt += 1) {
      order = build();
    }

    return order;
  }

  /**
   * Fisher-Yates shuffle of a copy of the given list.
   * @param {string[]} values Values to shuffle.
   * @returns {string[]} A new, shuffled array.
   */
  shuffleList(values) {
    const order = [...values];

    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    return order;
  }

  /**
   * Restores a persisted placement if, and only if, program and depot
   * together still cover the current line set exactly (solution and
   * distractors). Otherwise falls back to the initial placement (e.g. lines
   * were edited by the author after the learner started).
   * @param {string[]} previousOrder Persisted program line ids.
   * @param {string[]} previousDepot Persisted depot line ids.
   * @returns {{program: string[], depot: string[]}} A valid placement.
   */
  normalizeOrder(previousOrder, previousDepot) {
    const validIds = [...this.settings.lines, ...this.settings.distractors]
      .map((line) => line.id);

    const clean = (order) => (Array.isArray(order) ? order : [])
      .map((lineId) => String(lineId || ''))
      .filter((lineId) => validIds.includes(lineId));

    const program = clean(previousOrder);
    const depot = clean(previousDepot);
    const combined = [...program, ...depot];

    const isCompleteAndValid = combined.length === validIds.length
      && new Set(combined).size === validIds.length;

    return isCompleteAndValid ? { program, depot } : this.initialPlacement();
  }

  /**
   * Starting placement: without distractors every line is shuffled into the
   * program (the classic reorder task). With distractors the fixed scaffold
   * stays in the program and everything movable (solution and distractors)
   * starts shuffled in the depot, so the learner builds the program from
   * scratch and sorts out the distractors.
   * @returns {{program: string[], depot: string[]}} The initial placement.
   */
  initialPlacement() {
    if (this.settings.distractors.length === 0) {
      return {
        program: this.buildDisplayOrder(this.getCorrectLineIds()),
        depot: [],
      };
    }

    const program = this.settings.lines
      .filter((line) => line.fixed)
      .map((line) => line.id);
    const pool = this.settings.lines
      .filter((line) => !line.fixed)
      .map((line) => line.id)
      .concat(this.settings.distractors.map((line) => line.id));

    return { program, depot: this.shuffleList(pool) };
  }

  /**
   * Warns authors/developers about setups that cannot be solved or that
   * silently degrade, e.g. a block label split over non-adjacent lines.
   * Defensive authoring aid only, never shown to learners.
   * @returns {void}
   */
  validateConfig() {
    if (!this.question.isParsonsQuestion()) {
      return;
    }

    if (this.settings.lines.length < 2) {
      console.warn(
        'H5P.CodeQuestion: Parsons grading needs at least two lines to form '
        + 'an orderable program.',
      );
    }

    this.settings.lines.forEach((line) => {
      if (line.fixed && line.group !== null) {
        console.warn(
          `H5P.CodeQuestion: Parsons line ${line.id} is fixed and part of a `
          + 'block. Fixed lines cannot be rearranged, so the block label is '
          + 'ignored for them.',
        );
      }
    });

    if (this.settings.lines.length > 1
      && this.settings.lines.every((line) => line.fixed)) {
      console.warn(
        'H5P.CodeQuestion: All Parsons lines are fixed. Nothing is left to '
        + 'reorder, the task starts solved.',
      );
    }

    // Fixed slots pin their segment boundaries, so only the movable runs
    // between them produce different shuffles. A single possible arrangement
    // means the task starts solved.
    let arrangements = 1;
    let runLength = 0;
    const flushRun = () => {
      if (runLength > 1) {
        let factorial = 1;
        for (let i = 2; i <= runLength; i += 1) {
          factorial *= i;
        }
        arrangements *= factorial;
      }
      runLength = 0;
    };
    this.slots.forEach((slot) => {
      if (slot.fixed) {
        flushRun();
        return;
      }
      runLength += 1;
    });
    flushRun();

    if (this.settings.lines.length > 1 && arrangements <= 1) {
      console.warn(
        'H5P.CodeQuestion: Fixed Parsons lines leave only one possible '
        + 'arrangement, the task starts solved.',
      );
    }

    if (this.indentationTask) {
      if (!this.settings.lines.some((line) => line.indentLevel > 0)) {
        console.warn(
          'H5P.CodeQuestion: Parsons indentation task is enabled but no line '
          + 'is indented, so there is nothing to indent.',
        );
      }

      const uneven = this.settings.lines.some(
        (line) => this.expandIndent(line.code) % this.indentUnit !== 0,
      );
      if (uneven) {
        console.warn(
          'H5P.CodeQuestion: Parsons indentation is not a multiple of the '
          + `smallest indent (${this.indentUnit} spaces); levels are rounded.`,
        );
      }
    }

    const positions = new Map();
    this.settings.lines.forEach((line, index) => {
      if (line.group === null) {
        return;
      }

      positions.set(line.group, [...(positions.get(line.group) || []), index]);
    });

    positions.forEach((indexes, group) => {
      const isContiguous = indexes.every((value, position) => position === 0
        || value === indexes[position - 1] + 1);

      if (!isContiguous) {
        console.warn(
          `H5P.CodeQuestion: Parsons block "${group}" is split over `
          + 'non-adjacent lines. Only one run per label is treated as an '
          + 'interchangeable block.',
        );
      }
    });
  }

  getCorrectLineIds() {
    return this.settings.lines.map((line) => line.id);
  }

  /**
   * Grades the arrangement slot by slot. Within a slot the order of its lines
   * is free and lines are compared by their code, so two identical lines can
   * never make an otherwise correct program unsolvable. With distractors the
   * program must additionally hold exactly the solution lines: surplus
   * (distractor) or missing (left in the depot) lines fail.
   * @returns {boolean} True when every slot holds its authored lines.
   */
  hasCorrectOrder() {
    if (this.settings.lines.length === 0
      || this.currentParsonsOrder.length !== this.settings.lines.length) {
      return false;
    }

    return this.getSlotCorrectness().every(Boolean);
  }

  /**
   * Marks for every slot whether it currently holds its authored lines.
   * @returns {boolean[]} Correctness per slot, in authored slot order.
   */
  getSlotCorrectness() {
    let cursor = 0;

    return this.slots.map((slot) => {
      const keys = this.currentParsonsOrder
        .slice(cursor, cursor + slot.ids.length)
        .map((lineId) => this.currentLineKey(lineId));
      cursor += slot.ids.length;

      return sameCodeMultiset(keys, slot.keys);
    });
  }

  /**
   * True when the line is a fixed scaffold line pinned into the program.
   * @param {string} lineId Line id.
   * @returns {boolean} True when the line is fixed.
   */
  isFixedLine(lineId) {
    const slotIndex = this.slotIndexByLineId.get(lineId);
    return slotIndex !== undefined && this.slots[slotIndex].fixed === true;
  }

  /**
   * Zone (program or depot) a line currently sits in.
   * @param {string} lineId Line id.
   * @returns {{order: string[], name: string}} The owning list and its name.
   */
  getZone(lineId) {
    return this.currentParsonsOrder.includes(lineId)
      ? { order: this.currentParsonsOrder, name: 'program' }
      : { order: this.currentDepotOrder, name: 'depot' };
  }

  render() {
    const wrapper = document.createElement('fieldset');
    wrapper.className = 'codequestion-parsons';

    const legend = document.createElement('legend');
    legend.className = 'sr-only';
    legend.textContent = getCodeQuestionL10nValue(this.question.l10n, 'parsonsAnswer');
    wrapper.append(legend);

    const hint = document.createElement('p');
    hint.className = 'codequestion-parsons__hint';
    const hintKey = this.settings.distractors.length > 0
      ? (this.indentationTask ? 'parsonsInstructionsIndentDistractors' : 'parsonsInstructionsDistractors')
      : (this.indentationTask ? 'parsonsInstructionsIndent' : 'parsonsInstructions');
    hint.textContent = getCodeQuestionL10nValue(this.question.l10n, hintKey);
    wrapper.append(hint);

    const status = document.createElement('div');
    status.className = 'sr-only';
    status.setAttribute('aria-live', 'polite');
    this.parsonsStatusElement = status;
    wrapper.append(status);

    const list = document.createElement('ol');
    list.className = 'codequestion-parsons-list';
    list.addEventListener('dragover', (event) => this.handleListDragOver(event, 'program'));
    this.parsonsListElement = list;
    this.parsonsItemElements = new Map();

    wrapper.append(list);

    if (this.settings.distractors.length > 0) {
      const depotLabel = document.createElement('p');
      depotLabel.className = 'codequestion-parsons__depot-label';
      depotLabel.textContent = getCodeQuestionL10nValue(this.question.l10n, 'parsonsDepot');
      wrapper.append(depotLabel);

      const depot = document.createElement('ol');
      depot.className = 'codequestion-parsons-list codequestion-parsons-depot';
      depot.addEventListener('dragover', (event) => this.handleListDragOver(event, 'depot'));
      this.parsonsDepotListElement = depot;
      wrapper.append(depot);
    }

    this.reorderListDOM();
    this.parsonsFieldset = wrapper;

    return wrapper;
  }

  buildItemElement(lineId, zone) {
    const isFixed = this.isFixedLine(lineId);

    const li = document.createElement('li');
    li.className = 'codequestion-parsons-item';
    if (isFixed) {
      li.classList.add('codequestion-parsons-item--fixed');
    }
    li.dataset.lineId = lineId;
    li.dataset.zone = zone;
    li.draggable = !isFixed;
    li.addEventListener('dragstart', (event) => this.handleDragStart(event, lineId));
    li.addEventListener('dragover', (event) => this.handleDragOver(event, lineId));
    li.addEventListener('drop', (event) => this.handleDrop(event));
    li.addEventListener('dragend', () => this.handleDragEnd());
    // Touch/pen dragging: HTML5 drag events do not fire on touchscreens.
    li.addEventListener('pointerdown', (event) => this.handlePointerDown(event, lineId));

    const handle = document.createElement('span');
    handle.className = 'codequestion-parsons-item__handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.textContent = '⠿';

    const body = document.createElement('pre');
    body.className = 'codequestion-parsons-item__code';
    const code = document.createElement('code');
    code.textContent = this.indentationTask
      ? (this.strippedById.get(lineId) || '')
      : (this.codeById.get(lineId) || '');
    body.append(code);
    this.applyIndentStyle(body, lineId);

    const state = document.createElement('span');
    state.className = 'codequestion-parsons-item__state sr-only';
    if (isFixed) {
      state.textContent = getCodeQuestionL10nValue(this.question.l10n, 'parsonsFixedLine');
    }

    const controls = document.createElement('span');
    controls.className = 'codequestion-parsons-item__controls';

    if (!isFixed) {
      const upButton = document.createElement('button');
      upButton.type = 'button';
      upButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--up';
      upButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'moveItemUp'));
      upButton.textContent = '↑';
      upButton.addEventListener('click', () => this.moveItem(lineId, -1));

      const downButton = document.createElement('button');
      downButton.type = 'button';
      downButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--down';
      downButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'moveItemDown'));
      downButton.textContent = '↓';
      downButton.addEventListener('click', () => this.moveItem(lineId, 1));

      controls.append(upButton, downButton);
    }

    if (this.indentationTask && !isFixed && zone === 'program') {
      const outdentButton = document.createElement('button');
      outdentButton.type = 'button';
      outdentButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--outdent';
      outdentButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'parsonsIndentLess'));
      outdentButton.textContent = '⇤';
      outdentButton.addEventListener('click', () => this.changeIndent(lineId, -1));

      const indentButton = document.createElement('button');
      indentButton.type = 'button';
      indentButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--indent';
      indentButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'parsonsIndentMore'));
      indentButton.textContent = '⇥';
      indentButton.addEventListener('click', () => this.changeIndent(lineId, 1));

      controls.append(outdentButton, indentButton);
    }

    if (zone === 'depot') {
      const insertButton = document.createElement('button');
      insertButton.type = 'button';
      insertButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--insert';
      insertButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'parsonsMoveToProgram'));
      insertButton.textContent = '↥';
      insertButton.addEventListener('click', () => this.moveToProgram(lineId));
      controls.append(insertButton);
    } else if (!isFixed) {
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--remove';
      removeButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'parsonsMoveToDepot'));
      removeButton.textContent = '↧';
      removeButton.addEventListener('click', () => this.moveToDepot(lineId));
      controls.append(removeButton);
    }

    li.append(handle, body, state, controls);

    this.parsonsItemElements.set(lineId, li);

    return li;
  }

  /**
   * Returns the item element for the line, rebuilding it when its zone
   * changed, because the controls differ between program and depot.
   * @param {string} lineId Line id.
   * @param {string} zone 'program' or 'depot'.
   * @returns {HTMLElement} The current item element.
   */
  getItemElement(lineId, zone) {
    const existing = this.parsonsItemElements?.get(lineId);
    if (existing && existing.dataset.zone === zone) {
      return existing;
    }

    // The controls differ between zones: drop the stale element of the old
    // zone, it would otherwise linger in its list forever.
    existing?.remove?.();

    return this.buildItemElement(lineId, zone);
  }

  /**
   * Moves a line up/down within its zone via the keyboard-accessible
   * controls, reorders the underlying array and DOM, and announces the new
   * position. Fixed lines block the swap in the program zone.
   * @param {string} lineId Id of the line to move.
   * @param {number} direction -1 to move up, 1 to move down.
   * @returns {void}
   */
  moveItem(lineId, direction) {
    const zone = this.getZone(lineId);
    const fromIndex = zone.order.indexOf(lineId);
    const toIndex = fromIndex + direction;

    if (fromIndex === -1 || toIndex < 0 || toIndex >= zone.order.length) {
      return;
    }

    if (zone.name === 'program'
      && (this.isFixedLine(lineId) || this.isFixedLine(zone.order[toIndex]))) {
      return;
    }

    zone.order.splice(fromIndex, 1);
    zone.order.splice(toIndex, 0, lineId);
    this.question.answerGiven = true;

    this.reorderListDOM();
    this.announcePosition(toIndex, zone.order);
    this.focusMoveButton(lineId, direction);
  }

  /**
   * Moves a line from the depot into the program, landing at the end of its
   * own segment (before the next fixed line), so it can never get stuck on
   * the wrong side of a fixed line. Distractors have no segment and land at
   * the program end.
   * @param {string} lineId Id of the line to move.
   * @returns {void}
   */
  moveToProgram(lineId) {
    if (this.currentParsonsOrder.includes(lineId)) {
      return;
    }

    const fromIndex = this.currentDepotOrder.indexOf(lineId);
    if (fromIndex === -1) {
      return;
    }

    this.currentDepotOrder.splice(fromIndex, 1);
    const insertAt = this.getProgramInsertIndex(lineId);
    this.currentParsonsOrder.splice(insertAt, 0, lineId);
    this.question.answerGiven = true;

    this.reorderListDOM();
    this.announcePosition(insertAt, this.currentParsonsOrder);
    this.focusZoneButton(lineId, '.codequestion-parsons-item__move--remove');
  }

  /**
   * Moves a line from the program back into the depot. Fixed scaffold lines
   * stay in the program.
   * @param {string} lineId Id of the line to move.
   * @returns {void}
   */
  moveToDepot(lineId) {
    if (this.isFixedLine(lineId) || this.currentDepotOrder.includes(lineId)) {
      return;
    }

    const fromIndex = this.currentParsonsOrder.indexOf(lineId);
    if (fromIndex === -1) {
      return;
    }

    this.currentParsonsOrder.splice(fromIndex, 1);
    this.currentDepotOrder.push(lineId);
    this.question.answerGiven = true;

    this.reorderListDOM();
    this.announcePosition(this.currentDepotOrder.length - 1, this.currentDepotOrder);
    this.focusZoneButton(lineId, '.codequestion-parsons-item__move--insert');
  }

  /**
   * Index in the program a line from the depot belongs to: after the last
   * line of its segment, i.e. right before the next fixed slot (which always
   * sits in the program). Distractors have no authored slot and are appended.
   * @param {string} lineId Id of the line to insert.
   * @returns {number} Insertion index in `currentParsonsOrder`.
   */
  getProgramInsertIndex(lineId) {
    const slotIndex = this.slotIndexByLineId.get(lineId);
    if (slotIndex === undefined) {
      return this.currentParsonsOrder.length;
    }

    for (let index = slotIndex + 1; index < this.slots.length; index += 1) {
      if (!this.slots[index].fixed) {
        continue;
      }

      const position = this.currentParsonsOrder.indexOf(this.slots[index].ids[0]);
      if (position !== -1) {
        return position;
      }
    }

    return this.currentParsonsOrder.length;
  }

  /**
   * Re-appends the existing line elements in their current order and zone,
   * rebuilding only the items whose zone changed, so DOM identity (and thus
   * most event listeners) survives.
   * @returns {void}
   */
  reorderListDOM() {
    if (!this.parsonsListElement || !this.parsonsItemElements) {
      return;
    }

    this.currentParsonsOrder.forEach((lineId) => {
      this.parsonsListElement.append(this.getItemElement(lineId, 'program'));
    });

    if (this.parsonsDepotListElement) {
      this.currentDepotOrder.forEach((lineId) => {
        this.parsonsDepotListElement.append(this.getItemElement(lineId, 'depot'));
      });
    }
  }

  announcePosition(index, order) {
    if (!this.parsonsStatusElement) {
      return;
    }

    this.parsonsStatusElement.textContent = tCodeQuestion(this.question.l10n, 'itemMovedTo', {
      position: index + 1,
      total: order.length,
    });
  }

  focusMoveButton(lineId, direction) {
    this.focusZoneButton(
      lineId,
      direction < 0
        ? '.codequestion-parsons-item__move--up'
        : '.codequestion-parsons-item__move--down',
    );
  }

  focusZoneButton(lineId, selector) {
    this.parsonsItemElements?.get(lineId)?.querySelector?.(selector)?.focus?.();
  }

  /**
   * Applies the learner-chosen indent level as visual padding on the code
   * block (the text itself is stripped in indentation-task mode).
   * @param {HTMLElement} element The code block element.
   * @param {string} lineId Line id.
   * @returns {void}
   */
  applyIndentStyle(element, lineId) {
    if (!element) {
      return;
    }

    if (this.indentationTask) {
      const level = this.currentIndents.get(lineId) ?? 0;
      element.style.paddingLeft = `${level * 1.5}em`;
    } else {
      element.style.paddingLeft = '';
    }
  }

  /**
   * Changes a line's indent level via the indent/outdent buttons, clamped to
   * [0, maxIndentLevel], updates the visual indent and announces the level.
   * @param {string} lineId Id of the line.
   * @param {number} delta -1 to outdent, 1 to indent.
   * @returns {void}
   */
  changeIndent(lineId, delta) {
    if (!this.indentationTask || this.isFixedLine(lineId)) {
      return;
    }

    const current = this.currentIndents.get(lineId) ?? 0;
    const next = Math.min(this.maxIndentLevel, Math.max(0, current + delta));
    if (next === current) {
      return;
    }

    this.currentIndents.set(lineId, next);
    this.question.answerGiven = true;

    const element = this.parsonsItemElements?.get(lineId);
    this.applyIndentStyle(element?.querySelector?.('.codequestion-parsons-item__code'), lineId);
    this.announceIndent(next);
    this.focusZoneButton(
      lineId,
      delta > 0
        ? '.codequestion-parsons-item__move--indent'
        : '.codequestion-parsons-item__move--outdent',
    );
  }

  announceIndent(level) {
    if (!this.parsonsStatusElement) {
      return;
    }

    this.parsonsStatusElement.textContent = tCodeQuestion(this.question.l10n, 'parsonsIndentLevel', {
      level: level + 1,
    });
  }

  handleDragStart(event, lineId) {
    if (this.parsonsFieldset?.disabled || this.isFixedLine(lineId)) {
      event.preventDefault();
      return;
    }

    this.draggedParsonsItemId = lineId;
    event.dataTransfer?.setData('text/plain', lineId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
    event.currentTarget?.classList?.add('is-dragging');
  }

  handleDragOver(event, lineId) {
    if (this.parsonsFieldset?.disabled || !this.draggedParsonsItemId) {
      return;
    }

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }

    const draggedId = this.draggedParsonsItemId;
    if (draggedId === lineId) {
      return;
    }

    const draggedZone = this.getZone(draggedId);
    const hoveredZone = this.getZone(lineId);

    if (draggedZone.name !== hoveredZone.name) {
      if (hoveredZone.name === 'program') {
        this.moveToProgram(draggedId);
      } else {
        this.moveToDepot(draggedId);
      }
      return;
    }

    const order = draggedZone.order;
    const fromIndex = order.indexOf(draggedId);
    const toIndex = order.indexOf(lineId);

    if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
      return;
    }

    // Fixed scaffold lines never move and nothing may cross them.
    if (draggedZone.name === 'program') {
      const from = Math.min(fromIndex, toIndex);
      const to = Math.max(fromIndex, toIndex);
      for (let index = from; index <= to; index += 1) {
        if (this.isFixedLine(order[index])) {
          return;
        }
      }
    }

    order.splice(fromIndex, 1);
    order.splice(toIndex, 0, draggedId);
    this.reorderListDOM();
  }

  /**
   * Dropping a line onto the other zone's list moves it there (appended in
   * the depot, at its segment position in the program).
   * @param {Event} event The dragover event on a zone list.
   * @param {string} zone 'program' or 'depot'.
   * @returns {void}
   */
  handleListDragOver(event, zone) {
    if (this.parsonsFieldset?.disabled || !this.draggedParsonsItemId) {
      return;
    }

    const draggedZone = this.getZone(this.draggedParsonsItemId);
    if (draggedZone.name === zone) {
      return;
    }

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }

    if (zone === 'program') {
      this.moveToProgram(this.draggedParsonsItemId);
    } else {
      this.moveToDepot(this.draggedParsonsItemId);
    }
  }

  handleDrop(event) {
    event.preventDefault();
    if (this.draggedParsonsItemId) {
      this.question.answerGiven = true;
    }
  }

  handleDragEnd() {
    this.parsonsFieldset
      ?.querySelectorAll?.('.codequestion-parsons-item.is-dragging')
      ?.forEach((element) => element.classList.remove('is-dragging'));

    this.draggedParsonsItemId = null;
  }

  /**
   * Starts a touch/pen drag. Mouse pointers keep using native HTML5 drag and
   * drop, so the two mechanisms never compete.
   * @param {PointerEvent} event The pointerdown event.
   * @param {string} lineId Id of the line under the pointer.
   * @returns {void}
   */
  handlePointerDown(event, lineId) {
    if (this.parsonsFieldset?.disabled || this.isFixedLine(lineId)) {
      return;
    }
    if (event.pointerType === 'mouse') {
      return;
    }
    if (event.target?.closest?.('button')) {
      return;
    }

    // A previous drag never saw its pointerup (e.g. a second finger): end it
    // first so its window listeners are not leaked.
    if (this.pointerDrag) {
      this.endPointerDrag(false);
    }

    const startX = event.clientX || 0;
    const startY = event.clientY || 0;
    this.pointerDrag = { lineId, startX, startY, active: false, lastHoverId: null };

    const move = (moveEvent) => this.handlePointerMove(moveEvent);
    const up = () => this.endPointerDrag(true);
    const cancel = () => this.endPointerDrag(false);

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    this.pointerDragCleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }

  /**
   * Tracks an active touch/pen drag: after a small movement threshold the
   * dragged line follows the pointer, reordering within its zone or moving
   * between program and depot exactly like HTML5 dragover.
   * @param {PointerEvent} event The pointermove event.
   * @returns {void}
   */
  handlePointerMove(event) {
    const drag = this.pointerDrag;
    if (!drag || this.parsonsFieldset?.disabled) {
      return;
    }

    if (!drag.active) {
      const distance = Math.hypot(
        (event.clientX || 0) - drag.startX,
        (event.clientY || 0) - drag.startY,
      );
      if (distance < 8) {
        return;
      }

      drag.active = true;
      this.draggedParsonsItemId = drag.lineId;
      this.parsonsItemElements?.get(drag.lineId)?.classList.add('is-dragging');
    }

    const element = document.elementFromPoint?.(event.clientX, event.clientY);
    if (!element) {
      return;
    }

    const fakeEvent = { preventDefault: () => {}, dataTransfer: null };
    const item = element.closest?.('.codequestion-parsons-item');

    if (item?.dataset.lineId
      && item.dataset.lineId !== drag.lineId
      && item.dataset.lineId !== drag.lastHoverId) {
      drag.lastHoverId = item.dataset.lineId;
      this.handleDragOver(fakeEvent, item.dataset.lineId);
      return;
    }

    const list = element.closest?.('ol');
    if (list === this.parsonsListElement || list === this.parsonsDepotListElement) {
      this.handleListDragOver(fakeEvent, list === this.parsonsListElement ? 'program' : 'depot');
    }
  }

  /**
   * Ends a touch/pen drag, committing the answer when the drag was active.
   * @param {boolean} commit True on pointerup, false on pointercancel.
   * @returns {void}
   */
  endPointerDrag(commit) {
    const drag = this.pointerDrag;
    this.pointerDrag = null;
    this.pointerDragCleanup?.();
    this.pointerDragCleanup = null;

    if (drag?.active) {
      if (commit) {
        this.question.answerGiven = true;
      }
      this.handleDragEnd();
    }
  }

  /**
   * Enables/disables the Parsons controls, e.g. once an attempt has been
   * checked, until the learner retries.
   * @param {boolean} locked True to disable further reordering.
   * @returns {void}
   */
  setLocked(locked) {
    if (this.parsonsFieldset) {
      this.parsonsFieldset.disabled = locked;
    }
  }

  /**
   * Marks each line as correctly/incorrectly placed after checking: program
   * lines via the slot/LIS logic, surplus program lines (e.g. distractors) as
   * incorrect, depot lines as correct only when they are distractors the
   * learner rightly left out.
   * @returns {void}
   */
  applyFeedback() {
    if (!this.parsonsFieldset) {
      return;
    }

    showExplanation(this.question, this.parsonsFieldset, this.settings.explanation);
    const inLongestRun = increasingSlotRun(this.getDisplayedSlotMatches());

    const mark = (lineId, isCorrect) => {
      const element = this.parsonsItemElements?.get(lineId);
      if (!element) {
        return;
      }

      element.classList.remove('codequestion-parsons-item--correct', 'codequestion-parsons-item--incorrect');
      element.classList.add(
        isCorrect ? 'codequestion-parsons-item--correct' : 'codequestion-parsons-item--incorrect',
      );

      const state = element.querySelector('.codequestion-parsons-item__state');
      if (state) {
        state.textContent = getCodeQuestionL10nValue(
          this.question.l10n,
          isCorrect ? 'choiceCorrect' : 'choiceIncorrect',
        );
      }
    };

    // A slot and its lines are correct when the slot holds authored lines and
    // belongs to the longest run of slots already in their authored relative
    // order. Everything else has to move.
    const marked = new Set();
    let cursor = 0;
    this.slots.forEach((slot, index) => {
      const isCorrect = inLongestRun.has(index);
      this.currentParsonsOrder
        .slice(cursor, cursor + slot.ids.length)
        .forEach((lineId) => {
          mark(lineId, isCorrect);
          marked.add(lineId);
        });
      cursor += slot.ids.length;
    });

    // Surplus program lines beyond the solution slots, e.g. distractors the
    // learner placed into the program, are always wrong.
    this.currentParsonsOrder.forEach((lineId) => {
      if (!marked.has(lineId)) {
        mark(lineId, false);
      }
    });

    // In the depot only distractors are placed correctly; solution lines
    // left behind are missing from the program.
    this.currentDepotOrder.forEach((lineId) => {
      mark(lineId, this.distractorIds.has(lineId));
    });
  }

  /**
   * Matches every displayed slot to the authored slot whose lines it holds;
   * mixed slots match nothing. Each authored slot is matched at most once, and
   * among equally coded authored slots the earliest unused one wins, so
   * identical lines stay interchangeable.
   * @returns {Array<number|null>} Authored slot index per displayed slot.
   */
  getDisplayedSlotMatches() {
    const available = this.slots.map((_slot, index) => index);
    let cursor = 0;

    return this.slots.map((slot) => {
      const keys = this.currentParsonsOrder
        .slice(cursor, cursor + slot.ids.length)
        .map((lineId) => this.currentLineKey(lineId));
      cursor += slot.ids.length;

      const authored = available.find((index) => sameCodeMultiset(keys, this.slots[index].keys));
      if (authored === undefined) {
        return null;
      }

      available.splice(available.indexOf(authored), 1);
      return authored;
    });
  }

  /**
   * Removes any correct/incorrect markup from the lines, e.g. before a
   * retry.
   * @returns {void}
   */
  clearFeedback() {
    clearExplanation(this.parsonsFieldset);
    this.parsonsItemElements?.forEach((element, lineId) => {
      element.classList.remove('codequestion-parsons-item--correct', 'codequestion-parsons-item--incorrect');
      const state = element.querySelector('.codequestion-parsons-item__state');
      if (state) {
        state.textContent = this.isFixedLine(lineId)
          ? getCodeQuestionL10nValue(this.question.l10n, 'parsonsFixedLine')
          : '';
      }
    });
  }

  /**
   * Re-shuffles the placement and clears rendered feedback, e.g. on retry.
   * @returns {void}
   */
  reset() {
    const placement = this.initialPlacement();
    this.currentParsonsOrder = placement.program;
    this.currentDepotOrder = placement.depot;
    this.currentIndents = this.normalizeIndents(null);
    this.setLocked(false);
    this.clearFeedback();
    this.reorderListDOM();
    this.parsonsItemElements?.forEach((element, lineId) => {
      this.applyIndentStyle(element.querySelector('.codequestion-parsons-item__code'), lineId);
    });
  }
}
