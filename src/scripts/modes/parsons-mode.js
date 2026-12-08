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
 */
export default class ParsonsMode {
  constructor(question, rawSettings = {}, previousOrder) {
    this.question = question;
    this.settings = this.normalizeSettings(rawSettings);
    this.slots = this.buildSlots(this.settings.lines);
    this.codeById = new Map(this.settings.lines.map((line) => [line.id, line.code]));
    this.slotIndexByLineId = new Map();
    this.slots.forEach((slot, index) => {
      slot.ids.forEach((lineId) => this.slotIndexByLineId.set(lineId, index));
    });
    this.currentParsonsOrder = this.normalizeOrder(previousOrder, this.settings.lines);
    this.validateConfig();

    this.parsonsStatusElement = null;
    this.parsonsListElement = null;
    this.parsonsItemElements = null;
    this.parsonsFieldset = null;
    this.draggedParsonsItemId = null;
  }

  normalizeSettings(settings = {}) {
    const rawLines = Array.isArray(settings.lines) ? settings.lines : [];
    const lines = rawLines
      .map((line, index) => ({
        id: `line_${index}`,
        // Moodle's H5P validator stores plain text fields HTML-escaped (e.g. `>` as
        // `&gt;`); decode so the code is shown and graded as authored.
        code: typeof line?.code === 'string'
          ? this.question.getDecodedCode(line.code).replace(/\r\n/g, '\n')
          : '',
        // Lines that share a block label may appear in any order. The editor's
        // task assistant sets the label; authors normally never touch it.
        group: typeof line?.orderGroup === 'string' && line.orderGroup.trim() !== ''
          ? line.orderGroup.trim()
          : null,
      }))
      .filter((line) => line.code.trim() !== '');

    return { lines, explanation: normalizeExplanation(settings.explanation) };
  }

  /**
   * Splits the authored lines into slots: either a single line or a run of
   * lines sharing a block label. A slot keeps its position, its members may be
   * arranged freely. Without labels every line is its own slot, which is the
   * exact-order behaviour of tasks authored before blocks existed.
   * @param {Array<object>} lines Normalized lines in authored order.
   * @returns {Array<object>} Slots with their ids and code lines.
   */
  buildSlots(lines) {
    const slots = [];

    lines.forEach((line) => {
      const previous = slots[slots.length - 1];
      if (line.group !== null && previous && previous.group === line.group) {
        previous.ids.push(line.id);
        previous.codes.push(line.code);
        return;
      }

      slots.push({ group: line.group, ids: [line.id], codes: [line.code] });
    });

    return slots;
  }

  /**
   * Shuffles slots for the initial display order and on retry. Slots keep their
   * members together, the members themselves are shuffled too, so a block is
   * not revealed by keeping its authored internal order. A shuffle that equals
   * the authored order is discarded, so the task never starts solved.
   * @param {string[]} lineIds Line ids to shuffle.
   * @returns {string[]} A new, shuffled array of line ids.
   */
  buildDisplayOrder(lineIds) {
    if (lineIds.length < 2) {
      return [...lineIds];
    }

    const displayableIds = new Set(lineIds);
    const blocks = this.slots
      .map((slot) => slot.ids.filter((lineId) => displayableIds.has(lineId)))
      .filter((block) => block.length > 0);
    const solved = this.getCorrectLineIds().join('\u0000');

    let order = this.shuffleList(blocks).flatMap((block) => this.shuffleList(block));
    // Handing out the solved arrangement would trivialize the task, which is
    // likely for few lines (every second shuffle of two lines). Distinct line
    // ids always allow a different arrangement, so the loop terminates.
    for (let attempt = 0; attempt < 20 && order.join('\u0000') === solved; attempt += 1) {
      order = this.shuffleList(blocks).flatMap((block) => this.shuffleList(block));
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
   * Restores a persisted order if, and only if, it still matches the current
   * line set exactly. Otherwise falls back to a fresh shuffle (e.g. lines
   * were edited by the author after the learner started).
   * @param {string[]} previousOrder Persisted line id order.
   * @param {Array<object>} lines Currently configured Parsons lines.
   * @returns {string[]} A valid display order of line ids.
   */
  normalizeOrder(previousOrder, lines) {
    const validIds = lines.map((line) => line.id);
    const cleanedPrevious = (Array.isArray(previousOrder) ? previousOrder : [])
      .map((lineId) => String(lineId || ''))
      .filter((lineId) => validIds.includes(lineId));

    const isCompleteAndValid = cleanedPrevious.length === validIds.length
      && new Set(cleanedPrevious).size === validIds.length;

    return isCompleteAndValid ? cleanedPrevious : this.buildDisplayOrder(validIds);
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
   * never make an otherwise correct program unsolvable.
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
      const codes = this.currentParsonsOrder
        .slice(cursor, cursor + slot.ids.length)
        .map((lineId) => this.codeById.get(lineId));
      cursor += slot.ids.length;

      return sameCodeMultiset(codes, slot.codes);
    });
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
    hint.textContent = getCodeQuestionL10nValue(this.question.l10n, 'parsonsInstructions');
    wrapper.append(hint);

    const status = document.createElement('div');
    status.className = 'sr-only';
    status.setAttribute('aria-live', 'polite');
    this.parsonsStatusElement = status;
    wrapper.append(status);

    const list = document.createElement('ol');
    list.className = 'codequestion-parsons-list';
    this.parsonsListElement = list;
    this.parsonsItemElements = new Map();

    this.currentParsonsOrder.forEach((lineId) => {
      list.append(this.buildItemElement(lineId));
    });

    wrapper.append(list);
    this.parsonsFieldset = wrapper;

    return wrapper;
  }

  buildItemElement(lineId) {
    const line = this.settings.lines.find((candidate) => candidate.id === lineId);

    const li = document.createElement('li');
    li.className = 'codequestion-parsons-item';
    li.draggable = true;
    li.dataset.lineId = lineId;
    li.addEventListener('dragstart', (event) => this.handleDragStart(event, lineId));
    li.addEventListener('dragover', (event) => this.handleDragOver(event, lineId));
    li.addEventListener('drop', (event) => this.handleDrop(event));
    li.addEventListener('dragend', () => this.handleDragEnd());

    const handle = document.createElement('span');
    handle.className = 'codequestion-parsons-item__handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.textContent = '⠿';

    const body = document.createElement('pre');
    body.className = 'codequestion-parsons-item__code';
    const code = document.createElement('code');
    code.textContent = line?.code || '';
    body.append(code);

    const state = document.createElement('span');
    state.className = 'codequestion-parsons-item__state sr-only';

    const controls = document.createElement('span');
    controls.className = 'codequestion-parsons-item__controls';

    const upButton = document.createElement('button');
    upButton.type = 'button';
    upButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--up';
    upButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'moveItemUp'));
    upButton.addEventListener('click', () => this.moveItem(lineId, -1));

    const downButton = document.createElement('button');
    downButton.type = 'button';
    downButton.className = 'codequestion-parsons-item__move codequestion-parsons-item__move--down';
    downButton.setAttribute('aria-label', getCodeQuestionL10nValue(this.question.l10n, 'moveItemDown'));
    downButton.addEventListener('click', () => this.moveItem(lineId, 1));

    controls.append(upButton, downButton);
    li.append(handle, body, state, controls);

    this.parsonsItemElements.set(lineId, li);

    return li;
  }

  /**
   * Moves a line up/down via the keyboard-accessible controls, reorders the
   * underlying array and DOM, and announces the new position.
   * @param {string} lineId Id of the line to move.
   * @param {number} direction -1 to move up, 1 to move down.
   * @returns {void}
   */
  moveItem(lineId, direction) {
    const fromIndex = this.currentParsonsOrder.indexOf(lineId);
    const toIndex = fromIndex + direction;

    if (fromIndex === -1 || toIndex < 0 || toIndex >= this.currentParsonsOrder.length) {
      return;
    }

    this.currentParsonsOrder.splice(fromIndex, 1);
    this.currentParsonsOrder.splice(toIndex, 0, lineId);
    this.question.answerGiven = true;

    this.reorderListDOM();
    this.announcePosition(toIndex);
    this.focusMoveButton(lineId, direction);
  }

  /**
   * Re-appends the existing line elements in `currentParsonsOrder`, without
   * recreating them, so DOM identity (and thus event listeners) survives.
   * @returns {void}
   */
  reorderListDOM() {
    if (!this.parsonsListElement || !this.parsonsItemElements) {
      return;
    }

    this.currentParsonsOrder.forEach((lineId) => {
      const element = this.parsonsItemElements.get(lineId);
      if (element) {
        this.parsonsListElement.append(element);
      }
    });
  }

  announcePosition(index) {
    if (!this.parsonsStatusElement) {
      return;
    }

    this.parsonsStatusElement.textContent = tCodeQuestion(this.question.l10n, 'itemMovedTo', {
      position: index + 1,
      total: this.currentParsonsOrder.length,
    });
  }

  focusMoveButton(lineId, direction) {
    const selector = direction < 0
      ? '.codequestion-parsons-item__move--up'
      : '.codequestion-parsons-item__move--down';

    this.parsonsItemElements?.get(lineId)?.querySelector?.(selector)?.focus?.();
  }

  handleDragStart(event, lineId) {
    if (this.parsonsFieldset?.disabled) {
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

    if (this.draggedParsonsItemId === lineId) {
      return;
    }

    const fromIndex = this.currentParsonsOrder.indexOf(this.draggedParsonsItemId);
    const toIndex = this.currentParsonsOrder.indexOf(lineId);

    if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
      return;
    }

    this.currentParsonsOrder.splice(fromIndex, 1);
    this.currentParsonsOrder.splice(toIndex, 0, this.draggedParsonsItemId);
    this.reorderListDOM();
  }

  handleDrop(event) {
    event.preventDefault();
    if (this.draggedParsonsItemId) {
      this.question.answerGiven = true;
    }
  }

  handleDragEnd() {
    this.parsonsListElement
      ?.querySelectorAll?.('.codequestion-parsons-item.is-dragging')
      ?.forEach((element) => element.classList.remove('is-dragging'));

    this.draggedParsonsItemId = null;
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
   * Marks each line as correctly/incorrectly placed after checking.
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
    let cursor = 0;
    this.slots.forEach((slot, index) => {
      const isCorrect = inLongestRun.has(index);
      this.currentParsonsOrder
        .slice(cursor, cursor + slot.ids.length)
        .forEach((lineId) => mark(lineId, isCorrect));
      cursor += slot.ids.length;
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
      const codes = this.currentParsonsOrder
        .slice(cursor, cursor + slot.ids.length)
        .map((lineId) => this.codeById.get(lineId));
      cursor += slot.ids.length;

      const authored = available.find((index) => sameCodeMultiset(codes, this.slots[index].codes));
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
    this.parsonsItemElements?.forEach((element) => {
      element.classList.remove('codequestion-parsons-item--correct', 'codequestion-parsons-item--incorrect');
      const state = element.querySelector('.codequestion-parsons-item__state');
      if (state) {
        state.textContent = '';
      }
    });
  }

  /**
   * Re-shuffles the line order and clears rendered feedback, e.g. on retry.
   * @returns {void}
   */
  reset() {
    this.currentParsonsOrder = this.buildDisplayOrder(this.getCorrectLineIds());
    this.setLocked(false);
    this.clearFeedback();
    this.reorderListDOM();
  }
}
