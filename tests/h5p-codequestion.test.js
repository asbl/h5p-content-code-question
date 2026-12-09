import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createTester: vi.fn(),
  manualFactoryInstances: [],
}));

vi.mock('../src/scripts/runtime/factory-runtime-manual', () => ({
  default: class ManualRuntimeFactoryMock {
    constructor(runtimeClass, resizeActionHandler, stopActionHandler, options = []) {
      this.runtimeClass = runtimeClass;
      this.resizeActionHandler = resizeActionHandler;
      this.stopActionHandler = stopActionHandler;
      this.options = options;
      mocks.manualFactoryInstances.push(this);
    }
  },
}));

vi.mock('../src/scripts/container/factory-container', () => ({
  default: class ContainerFactoryMock {},
}));

vi.mock('../src/scripts/tester/factory-tester', () => ({
  default: class CodeTesterFactoryMock {
    create() {
      return mocks.createTester();
    }
  },
}));

vi.mock('../src/scripts/runtime/factory-runtime-test', () => ({
  default: class TestRuntimeFactoryMock {},
}));

vi.mock('../src/scripts/runtime/runtime', () => ({
  Runtime: class RuntimeMock {},
}));

vi.mock('../src/scripts/container/codequestion-container', () => ({
  default: class CodeQuestionContainerMock {},
}));

const { default: CodeQuestion } = await import('../src/scripts/h5p-codequestion.js');

describe('CodeQuestion', () => {
  beforeEach(() => {
    mocks.createTester.mockReset();
    mocks.manualFactoryInstances.length = 0;
    mocks.createTester.mockReturnValue({
      getScore: vi.fn(() => 0),
      reset: vi.fn(),
      view: {
        getDOM: () => document.createElement('div'),
      },
    });
  });

  it('treats placeholder grading selection as disabled grading', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'please_choose',
      },
    }, 1);

    expect(question.gradingMethod).toBeNull();
    expect(question.codeTester).toBeNull();
    expect(question.getScore()).toBe(0);
    expect(mocks.createTester).not.toHaveBeenCalled();
  });

  it('wires per-test-case xAPI reporting and restores persisted test results', () => {
    const tester = {
      getScore: vi.fn(() => 0),
      reset: vi.fn(),
      results: {
        restoreResults: vi.fn(),
        hasAnyResult: vi.fn(() => true),
        getResults: vi.fn(() => [1, 0]),
      },
      view: { getDOM: () => document.createElement('div') },
    };
    mocks.createTester.mockReturnValue(tester);

    const question = new CodeQuestion({
      gradingSettings: { gradingMethod: 'ioTestCases', testCases: [{ inputs: [] }, { inputs: [] }] },
    }, 7, { previousState: { testResults: [1, 0] } });

    expect(tester.onTestCaseResult).toBeTypeOf('function');
    expect(tester.results.restoreResults).toHaveBeenCalledWith([1, 0]);

    const sent = [];
    question.xapiReporter.sendTestCaseEvent = vi.fn((index, passed, testCase) => sent.push([index, passed, testCase]));
    tester.onTestCaseResult(1, false, { name: 'Second' });
    expect(sent).toEqual([[1, false, { name: 'Second' }]]);

    expect(question.getState().testResults).toEqual([1, 0]);
  });

  it('omits testResults from state when nothing passed yet', () => {
    const tester = {
      getScore: vi.fn(() => 0),
      reset: vi.fn(),
      results: {
        restoreResults: vi.fn(),
        hasAnyResult: vi.fn(() => false),
        getResults: vi.fn(() => [0]),
      },
      view: { getDOM: () => document.createElement('div') },
    };
    mocks.createTester.mockReturnValue(tester);

    const question = new CodeQuestion({
      gradingSettings: { gradingMethod: 'ioTestCases', testCases: [{ inputs: [] }] },
    }, 8);

    expect(question.getState()?.testResults).toBeUndefined();
  });

  describe.each(['multipleChoice', 'sortItems', 'ioTestCases'])('deadline scoring for %s', (gradingMethod) => {
    const createQuestion = (dueDateGroup) => {
      const question = new CodeQuestion({
        gradingSettings: {
          gradingMethod,
          dueDateGroup,
          multipleChoice: {
            choices: [
              { text: 'Wrong', correct: false },
              { text: 'Correct', correct: true },
            ],
          },
          sortItems: {
            items: [{ text: 'First' }, { text: 'Second' }],
          },
        },
      }, 1);
      question.selectedChoices.add('choice_1');
      question.currentSortOrder = ['item_0', 'item_1'];
      question.codeTester?.getScore.mockReturnValue(1);
      return question;
    };

    it.each([
      ['2026-10-23T11:59:59', true, '2026-10-23T12:00:00', 1],
      ['2026-10-23T12:00:00', true, '2026-10-23T12:00:00', 1],
      ['2026-10-23T12:00:01', true, '2026-10-23T12:00:00', 0.5],
      ['2026-10-23T12:00:01', false, '2026-10-23T12:00:00', 1],
      ['2026-10-23T12:00:01', true, undefined, 1],
      ['2026-10-23T12:00:01', true, '01.01.1970', 1],
      ['2026-10-23T12:00:01', true, '01.01.1970 00:00:00', 1],
    ])('scores at %s with enabled=%s and deadline=%s', (now, enableDueDate, duedate, fraction) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date(now));
        const question = createQuestion({ enableDueDate, duedate });

        expect(question.getScore()).toBe(question.getMaxScore() * fraction);

        question.selectedChoices.clear();
        question.currentSortOrder = ['item_1', 'item_0'];
        question.codeTester?.getScore.mockReturnValue(0);

        expect(question.getScore()).toBe(0);
      }
      finally {
        vi.useRealTimers();
      }
    });
  });

  describe('deadline notice for tasks without an editor', () => {
    let previousMarkdown;

    beforeEach(() => {
      previousMarkdown = globalThis.H5P.Markdown;
      globalThis.H5P.Markdown = class {
        getMarkdownDiv() {
          return document.createElement('div');
        }

        replaceMarkdown() {
          return Promise.resolve(this.getMarkdownDiv());
        }
      };
    });

    afterEach(() => {
      globalThis.H5P.Markdown = previousMarkdown;
    });

    const render = (gradingMethod, dueDateGroup) => {
      const question = new CodeQuestion({
        contentType: 'text_only',
        gradingSettings: {
          gradingMethod,
          dueDateGroup,
          multipleChoice: { choices: [{ text: 'a', correct: true }] },
          sortItems: { items: [{ text: 'a' }, { text: 'b' }] },
          parsons: { lines: [{ code: 'a = 1' }, { code: 'b = 2' }] },
          matching: { pairs: [{ left: 'a', right: '1' }, { left: 'b', right: '2' }] },
          shortAnswer: { answers: ['4'] },
        },
      }, 1);
      question.setContent = vi.fn();
      question.addButton = vi.fn();
      question.renderContentParts = () => document.createElement('div');
      question.setupInternalFrameResizeSync = vi.fn();
      question.registerDomElements();
      return question.parentDiv.querySelectorAll('.due-date-meta');
    };

    it.each(['multipleChoice', 'sortItems', 'parsons', 'matching', 'shortAnswer'])(
      'shows the deadline once for %s',
      (gradingMethod) => {
        const notices = render(gradingMethod, { enableDueDate: true, duedate: '2026-12-24T11:00:00.000Z' });

        expect(notices).toHaveLength(1);
        expect(notices[0].querySelector('.due-date-notice').textContent).not.toBe('');
      },
    );

    it.each([
      { enableDueDate: false, duedate: '2026-12-24T11:00:00.000Z' },
      { enableDueDate: true },
      { enableDueDate: true, duedate: '01.01.1970' },
      { enableDueDate: true, duedate: '01.01.1970 00:00:00' },
      { enableDueDate: true, duedate: 'bald' },
      undefined,
    ])('shows nothing for %o', (dueDateGroup) => {
      expect(render('multipleChoice', dueDateGroup)).toHaveLength(0);
    });
  });

  it('keeps partial code scores below the late-submission cap', () => {
    const question = new CodeQuestion({
      gradingSettings: { gradingMethod: 'ioTestCases' },
    }, 1);
    vi.spyOn(question, 'isLateSubmission').mockReturnValue(true);
    question.codeTester.getScore.mockReturnValue(0.25);

    expect(question.getScore()).toBe(0.5);
  });

  it('disables grading safely if the grading method is unsupported', () => {
    mocks.createTester.mockReturnValueOnce(null);

    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'unsupportedMethod',
      },
    }, 1);

    expect(question.gradingMethod).toBeNull();
    expect(question.codeTester).toBeNull();
  });

  it('shows only "Run" when no grading is configured', () => {
    // "Check answer" would be a no-op without test cases to evaluate against.
    const question = new CodeQuestion({}, 1);

    expect(question.codeTester).toBeNull();
    expect(question.hasRunButton).toBe(true);
    expect(question.hasCheckButton).toBe(false);
  });

  it('shows only "Check answer" once test cases are configured', () => {
    // "Run" executes interactively against whatever the editor currently
    // contains instead of the test cases' input values, which is confusing
    // next to "Check answer" once grading exists.
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'ioTestCases',
      },
    }, 1);

    expect(question.codeTester).not.toBeNull();
    expect(question.hasCheckButton).toBe(true);
    expect(question.hasRunButton).toBe(false);
  });

  it('shows "Check answer" for IDE-only content with grading configured too', () => {
    // Regression test: IDE-only content used to hide "Check answer"
    // unconditionally, which left graded IDE-only assignments with no way
    // to check the answer at all once "Run" was hidden for having grading.
    const question = new CodeQuestion({
      contentType: 'ide_only',
      gradingSettings: {
        gradingMethod: 'ioTestCases',
      },
    }, 1);

    expect(question.codeTester).not.toBeNull();
    expect(question.hasCheckButton).toBe(true);
    expect(question.hasRunButton).toBe(false);
  });

  it('shows only "Run" for IDE-only content without grading configured', () => {
    const question = new CodeQuestion({
      contentType: 'ide_only',
    }, 1);

    expect(question.codeTester).toBeNull();
    expect(question.hasCheckButton).toBe(false);
    expect(question.hasRunButton).toBe(true);
  });

  it('derives localized feedback text and applies score feedback consistently', () => {
    const question = new CodeQuestion({
      l10n: {
        successText: 'Correct',
        failedText: 'Incorrect',
        score: 'Punkte',
      },
    }, 1);
    question.setFeedback = vi.fn();
    question.success = vi.fn(() => true);

    expect(question.getFeedbackText()).toBe('Correct');

    question.applyScoreFeedback(2, 4);

    expect(question.setFeedback).toHaveBeenCalledWith('Correct', 2, 4, 'Punkte');

    question.success.mockReturnValue(false);

    expect(question.getFeedbackText()).toBe('Incorrect');
  });

  it('passes the raw content localization to runtimes', () => {
    const question = new CodeQuestion({
      l10n: {
        successText: 'Correct',
        customRuntimeLabel: 'Runtime text',
      },
    }, 1);

    expect(question.getRuntimeOptions()).toEqual({
      l10n: {
        successText: 'Correct',
        customRuntimeLabel: 'Runtime text',
      },
      enableDiagnosticLogs: false,
    });
  });

  it('shows a busy label on the check-answer button while tests are running', async () => {
    const question = new CodeQuestion({
      l10n: {
        checkAnswer: 'Check Answer',
        checkingAnswer: 'Checking...',
      },
    }, 1);
    const runtime = { start: vi.fn().mockResolvedValue() };
    const button = document.createElement('button');
    button.className = 'h5p-question-check-answer';
    button.textContent = 'Check Answer';

    question.codeTester = {
      reset: vi.fn(),
      getScore: vi.fn(() => 1),
    };
    question.codeContainer = {};
    question.getContainer = vi.fn(() => {
      const container = document.createElement('div');
      container.appendChild(button);
      return container;
    });
    question.getTestRuntimeFactory = vi.fn(() => ({ create: () => runtime }));
    question.sendAttemptedEvent = vi.fn();
    question.applyScoreFeedback = vi.fn();
    question.sendAnsweredEvent = vi.fn();
    question.resizeActionHandler = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();

    const pendingCheck = question.checkAction();

    expect(button.textContent).toBe('Checking...');
    expect(button.disabled).toBe(true);

    await pendingCheck;

    expect(button.textContent).toBe('Check Answer');
    expect(button.disabled).toBe(false);
    expect(question.scheduleEvaluationFrameSync).toHaveBeenCalledTimes(1);
  });

  it('clears prior check-answer feedback before a manual run starts', () => {
    const question = new CodeQuestion({}, 1);
    const run = vi.fn();

    question.removeFeedback = vi.fn();
    question.codeTester = { reset: vi.fn() };
    question.codeContainer = {
      stopSignal: true,
      stop_signal: true,
      run,
    };

    question.runAction();

    expect(question.removeFeedback).toHaveBeenCalledTimes(1);
    expect(question.codeTester.reset).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('clears a stale execution-error banner before check-answer evaluation starts', async () => {
    // Regression test: checkAction() used to call the non-existent
    // codeContainer.clearRunOutput(), which silently did nothing (optional
    // chaining on an undefined method). A stale "Program could not be run"
    // banner from an earlier manual run therefore kept showing even after a
    // fully correct submission passed the automated tests. checkAction()
    // must instead clear it via the real dismissExecutionError() API.
    const question = new CodeQuestion({
      l10n: {
        checkAnswer: 'Check Answer',
        checkingAnswer: 'Checking...',
      },
    }, 1);
    const runtime = { start: vi.fn().mockResolvedValue() };

    question.codeTester = {
      reset: vi.fn(),
      getScore: vi.fn(() => 1),
    };
    question.codeContainer = {
      dismissExecutionError: vi.fn(),
    };
    question.getContainer = vi.fn(() => {
      const container = document.createElement('div');
      const button = document.createElement('button');
      button.className = 'h5p-question-check-answer';
      button.textContent = 'Check Answer';
      container.appendChild(button);
      return container;
    });
    question.getTestRuntimeFactory = vi.fn(() => ({ create: () => runtime }));
    question.sendAttemptedEvent = vi.fn();
    question.applyScoreFeedback = vi.fn();
    question.sendAnsweredEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();

    await question.checkAction();

    expect(question.codeContainer.dismissExecutionError).toHaveBeenCalledTimes(1);
  });

  it('syncs iframe height after evaluation in framed mode', async () => {
    vi.useFakeTimers();

    const question = new CodeQuestion({}, 1);
    const originalWindow = globalThis.window;
    const iframeStyle = {};

    globalThis.window = {
      ...originalWindow,
      H5P: {
        isFramed: true,
        externalEmbed: false,
      },
      frameElement: {
        style: iframeStyle,
      },
    };

    Object.defineProperty(globalThis.document.body, 'scrollHeight', {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(globalThis.document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 630,
    });

    question.resizeActionHandler = vi.fn();

    try {
      question.scheduleEvaluationFrameSync();
      await vi.runAllTimersAsync();

      expect(iframeStyle.height).toBe('640px');
      expect(question.resizeActionHandler).not.toHaveBeenCalled();
    }
    finally {
      globalThis.window = originalWindow;
      vi.useRealTimers();
    }
  });

  it('syncs framed height after dom registration and on window resize', async () => {
    vi.useFakeTimers();

    const question = new CodeQuestion({}, 1);
    const originalWindow = globalThis.window;
    const iframeStyle = {};
    const resizeListeners = new Set();
    const resizeObserverInstances = [];
    class ResizeObserverMock {
      constructor(callback) {
        this.callback = callback;
        this.observe = vi.fn();
        this.disconnect = vi.fn();
        resizeObserverInstances.push(this);
      }
    }

    globalThis.window = {
      ...originalWindow,
      H5P: {
        isFramed: true,
        externalEmbed: false,
      },
      frameElement: {
        style: iframeStyle,
      },
      addEventListener: vi.fn((event, listener) => {
        if (event === 'resize') {
          resizeListeners.add(listener);
        }
      }),
      removeEventListener: vi.fn((event, listener) => {
        if (event === 'resize') {
          resizeListeners.delete(listener);
        }
      }),
      ResizeObserver: ResizeObserverMock,
    };

    Object.defineProperty(globalThis.document.body, 'scrollHeight', {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(globalThis.document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 630,
    });

    question.contentType = 'text_only';
    question.setContent = vi.fn();

    try {
      question.registerDomElements();
      await vi.runAllTimersAsync();

      expect(iframeStyle.height).toBe('640px');
      expect(globalThis.window.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(resizeListeners.size).toBe(1);
      expect(resizeObserverInstances).toHaveLength(1);
      expect(resizeObserverInstances[0].observe).toHaveBeenCalledTimes(3);

      Object.defineProperty(globalThis.document.body, 'scrollHeight', {
        configurable: true,
        value: 780,
      });
      Object.defineProperty(globalThis.document.documentElement, 'scrollHeight', {
        configurable: true,
        value: 760,
      });

      for (const listener of resizeListeners) {
        listener();
      }
      await vi.runAllTimersAsync();

      expect(iframeStyle.height).toBe('780px');

      question.destroy();

      expect(globalThis.window.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(resizeListeners.size).toBe(0);
      expect(resizeObserverInstances[0].disconnect).toHaveBeenCalledTimes(1);
    }
    finally {
      globalThis.window = originalWindow;
      vi.useRealTimers();
    }
  });

  it('marks framed evaluation resize suppression as active only during iframe sync', async () => {
    vi.useFakeTimers();

    const question = new CodeQuestion({}, 1);
    const originalWindow = globalThis.window;

    globalThis.window = {
      ...originalWindow,
      H5P: {
        isFramed: true,
        externalEmbed: false,
      },
      frameElement: {
        style: {},
      },
    };

    Object.defineProperty(globalThis.document.body, 'scrollHeight', {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(globalThis.document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 630,
    });

    try {
      question.scheduleEvaluationFrameSync();

      expect(question.suppressInternalFrameResizeEvents).toBe(true);

      await vi.runAllTimersAsync();

      expect(question.suppressInternalFrameResizeEvents).toBe(false);
    }
    finally {
      globalThis.window = originalWindow;
      vi.useRealTimers();
    }
  });

  it('normalizes showConsole and enableDueDate flags from params', () => {
    const questionHiddenConsole = new CodeQuestion({
      editorSettings: {
        showConsole: false,
      },
      gradingSettings: {
        dueDateGroup: {
          enableDueDate: true,
          duedate: '2026-12-24T11:00:00.000Z',
        },
      },
    }, 1);

    expect(questionHiddenConsole.hasConsole).toBe(false);
    expect(questionHiddenConsole.enableDueDate).toBe(true);
    expect(questionHiddenConsole.getCodeContainerOptions()).toMatchObject({
      hasConsole: false,
      workspaceAutosaveEnabled: false,
    });

    const questionDefaultConsole = new CodeQuestion({}, 2);
    expect(questionDefaultConsole.hasConsole).toBe(true);
    expect(questionDefaultConsole.enableDueDate).toBe(false);
    expect(questionDefaultConsole.getCodeContainerOptions()).toMatchObject({
      hasConsole: true,
      workspaceAutosaveEnabled: false,
    });

    const ideQuestion = new CodeQuestion({ contentType: 'ide_only' }, 3);
    expect(ideQuestion.getCodeContainerOptions()).toMatchObject({
      workspaceAutosaveEnabled: true,
      workspaceAutosaveKey: 'h5p-codequestion:3:pseudocode',
    });
  });

  it('uses the CodeMirror-compatible reset path in resetTask', () => {
    const question = new CodeQuestion({}, 1);
    const setCode = vi.fn();
    const legacySetValue = vi.fn();

    question.defaultCode = 'print(&quot;ok&quot;)';
    question.removeFeedback = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();
    question.resizeActionHandler = vi.fn();
    question.codeTester = { reset: vi.fn() };
    question.codeContainer = {
      setCode,
      reset: vi.fn(),
      session: { setValue: legacySetValue },
      set_decoded_code: vi.fn(() => 'legacy'),
    };

    question.resetTask();

    expect(setCode).toHaveBeenCalledWith('print("ok")');
    expect(legacySetValue).not.toHaveBeenCalled();
    expect(question.codeTester.reset).toHaveBeenCalledTimes(1);
    expect(question.codeContainer.reset).toHaveBeenCalledTimes(1);
    expect(question.codeContainer.stopSignal).toBe(false);
    expect(question.codeContainer.stop_signal).toBe(false);
  });

  it('resets stop signal before a manual run starts', () => {
    const question = new CodeQuestion({}, 1);
    const run = vi.fn();
    question.removeFeedback = vi.fn();
    question.codeTester = { reset: vi.fn() };
    question.codeContainer = {
      stopSignal: true,
      stop_signal: true,
      run,
    };

    question.runAction();

    expect(question.codeContainer.stopSignal).toBe(false);
    expect(question.codeContainer.stop_signal).toBe(false);
    expect(question.removeFeedback).toHaveBeenCalledTimes(1);
    expect(question.codeTester.reset).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reads shouldStop from both modern and legacy stop flags', () => {
    const question = new CodeQuestion({}, 1);

    question.codeContainer = { stopSignal: true };
    expect(question.shouldStop()).toBe(true);

    question.codeContainer = { stopSignal: false, stop_signal: true };
    expect(question.shouldStop()).toBe(true);

    question.codeContainer = { stopSignal: false, stop_signal: false };
    expect(question.shouldStop()).toBe(false);

    question.codeContainer = null;
    expect(question.shouldStop()).toBe(false);
  });

  it('persists assignment and inline editor workspace snapshots', () => {
    const question = new CodeQuestion({}, 1);
    const assignmentSnapshot = {
      entryFileName: 'main.py',
      activeFileName: 'main.py',
      files: [
        {
          name: 'main.py',
          code: 'print("answer")',
          visible: true,
          editable: true,
          isEntry: true,
        },
      ],
    };
    const inlineSnapshot = {
      entryFileName: 'main.py',
      activeFileName: 'main.py',
      files: [
        {
          name: 'main.py',
          code: 'x = [[blank:1]]',
          visible: true,
          editable: true,
          isEntry: true,
          blankValues: { 1: '5' },
        },
      ],
    };

    question.codeContainer = {
      getWorkspaceSnapshot: vi.fn(() => assignmentSnapshot),
    };
    question.codeContainers.set('inline-1', {
      getWorkspaceSnapshot: vi.fn(() => inlineSnapshot),
    });

    expect(question.getState()).toEqual({
      assignmentState: {
        workspaceSnapshot: assignmentSnapshot,
      },
      contentItemStates: {
        'inline-1': {
          workspaceSnapshot: inlineSnapshot,
        },
      },
    });
  });

  it('does not persist unchanged editor workspace snapshots', () => {
    const question = new CodeQuestion({}, 1);
    const defaultSnapshot = {
      entryFileName: 'main.py',
      activeFileName: 'main.py',
      files: [
        {
          name: 'main.py',
          code: 'print("default")',
          visible: true,
          editable: true,
          isEntry: true,
        },
      ],
    };

    question.codeContainer = {
      getWorkspaceSnapshot: vi.fn(() => defaultSnapshot),
      getDefaultWorkspaceSnapshot: vi.fn(() => defaultSnapshot),
    };

    expect(question.getState()).toBeUndefined();
  });

  it('restores inline editors from workspace snapshots without altering their authored params', () => {
    const question = new CodeQuestion({}, 1, {
      previousState: {
        contentItemStates: {
          inline: {
            blocklyWorkspaceState: { legacy: true },
            workspaceSnapshot: {
              entryFileName: 'main.py',
              activeFileName: 'main.py',
              files: [
                {
                  name: 'main.py',
                  code: 'print("workspace")',
                  visible: true,
                  editable: true,
                  isEntry: true,
                },
              ],
            },
          },
        },
      },
    });
    const codeContainer = {
      getDOM: vi.fn(() => document.createElement('div')),
    };
    const factory = {
      create: vi.fn(() => codeContainer),
    };
    const target = document.createElement('div');

    question.getContainerFactory = vi.fn(() => factory);
    question.applyContainerState = vi.fn();

    question.renderCodeContent(target, {
      id: 'inline',
      type: 'code',
      code: 'print("default")',
    }, 0);

    expect(question.getContainerFactory).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      'print("default")',
      false,
      {
        id: 'inline',
        type: 'code',
        code: 'print("default")',
      },
    );
    expect(question.applyContainerState).toHaveBeenCalledWith(
      codeContainer,
      expect.objectContaining({
        workspaceSnapshot: expect.any(Object),
      }),
    );
  });

  it('restores assignment workspace snapshot when creating the main code container', () => {
    const workspaceSnapshot = {
      entryFileName: 'main.py',
      activeFileName: 'main.py',
      files: [
        {
          name: 'main.py',
          code: 'print("restored")',
          visible: true,
          editable: true,
          isEntry: true,
        },
      ],
    };
    const codeContainer = {
      setWorkspaceSnapshot: vi.fn(),
    };
    const question = new CodeQuestion({}, 1, {
      previousState: {
        assignmentState: { workspaceSnapshot },
      },
    });

    question.getContainerFactory = vi.fn(() => ({
      create: () => codeContainer,
    }));

    question.createCodeContainer();

    expect(codeContainer.setWorkspaceSnapshot).toHaveBeenCalledWith(workspaceSnapshot);
    expect(question.codeContainer).toBe(codeContainer);
  });

  it('wires ManualRuntimeFactory stop callback to shouldStop()', () => {
    const question = new CodeQuestion({}, 1);
    question.shouldStop = vi.fn(() => true);

    question.getManualRuntimeFactory();

    const [factory] = mocks.manualFactoryInstances;
    expect(factory).toBeDefined();
    expect(factory.stopActionHandler()).toBe(true);
    expect(question.shouldStop).toHaveBeenCalledTimes(1);
  });

  it('destroys existing code containers before rebuilding DOM', () => {
    const question = new CodeQuestion({}, 1);
    const assignmentContainer = { destroy: vi.fn() };
    const inlineContainer = { destroy: vi.fn() };

    question.codeContainer = assignmentContainer;
    question.codeContainers.set('inline-1', inlineContainer);
    question.contentType = 'text_only';
    question.setContent = vi.fn();

    question.registerDomElements();

    expect(assignmentContainer.destroy).toHaveBeenCalledTimes(1);
    expect(inlineContainer.destroy).toHaveBeenCalledTimes(1);
    expect(question.codeContainer).toBeNull();
    expect(question.codeContainers.size).toBe(0);
  });

  it('adds the concrete question class to the outer H5P question root', () => {
    const question = new CodeQuestion({}, 1);
    const root = document.createElement('div');
    root.className = 'h5p-question';

    question.contentType = 'text_only';
    question.setContent = vi.fn((content) => {
      const contentWrapper = document.createElement('div');
      contentWrapper.className = 'h5p-question-content';
      contentWrapper.append(content);
      root.append(contentWrapper);
    });

    question.registerDomElements();

    expect(root.classList.contains('h5p-codequestion')).toBe(true);
  });

  it('keeps the shared codequestion class when a subtype provides its own class', () => {
    class CustomQuestion extends CodeQuestion {
      getQuestionName() {
        return 'h5p-custom-question';
      }
    }

    const question = new CustomQuestion({}, 1);
    const root = document.createElement('div');
    root.className = 'h5p-question';

    question.contentType = 'text_only';
    question.setContent = vi.fn((content) => {
      const contentWrapper = document.createElement('div');
      contentWrapper.className = 'h5p-question-content';
      contentWrapper.append(content);
      root.append(contentWrapper);
    });

    question.registerDomElements();

    expect(root.classList.contains('h5p-codequestion')).toBe(true);
    expect(root.classList.contains('h5p-custom-question')).toBe(true);
    expect(question.parentDiv.classList.contains('h5p-codequestion')).toBe(true);
    expect(question.parentDiv.classList.contains('h5p-custom-question')).toBe(true);
  });

  it('exposes a direct destroy() teardown entrypoint', () => {
    const question = new CodeQuestion({}, 1);
    const assignmentContainer = { destroy: vi.fn() };
    const inlineContainerA = { destroy: vi.fn() };
    const inlineContainerB = { destroy: vi.fn() };

    question.codeContainer = assignmentContainer;
    question.codeContainerParent = document.createElement('div');
    question.codeContainers.set('inline-a', inlineContainerA);
    question.codeContainers.set('inline-b', inlineContainerB);

    question.destroy();

    expect(assignmentContainer.destroy).toHaveBeenCalledTimes(1);
    expect(inlineContainerA.destroy).toHaveBeenCalledTimes(1);
    expect(inlineContainerB.destroy).toHaveBeenCalledTimes(1);
    expect(question.codeContainer).toBeNull();
    expect(question.codeContainerParent).toBeNull();
    expect(question.codeContainers.size).toBe(0);
  });

  it('renders inline code editor when options.showEditor is true', () => {
    const question = new CodeQuestion({}, 1);
    const inlineContainer = {
      getDOM: () => document.createElement('div'),
    };

    question.getContainerFactory = vi.fn(() => ({
      create: () => inlineContainer,
    }));

    const wrapper = document.createElement('div');
    question.renderCodeContent(wrapper, {
      id: 'inline-1',
      code: 'print(1)',
      options: {
        showEditor: true,
      },
    }, 0);

    expect(question.getContainerFactory).toHaveBeenCalledTimes(1);
    expect(question.codeContainers.get('inline-1')).toBe(inlineContainer);
  });

  it('hides inline code editor when options.showEditor is false', () => {
    const question = new CodeQuestion({}, 1);
    question.getContainerFactory = vi.fn();
    const originalMarkdown = H5P.Markdown;

    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const pre = document.createElement('pre');
        pre.textContent = this.markdown;
        return pre;
      }
    };

    const wrapper = document.createElement('div');
    try {
      question.renderCodeContent(wrapper, {
        code: 'print(1)',
        options: {
          showEditor: false,
        },
      }, 0);

      expect(question.getContainerFactory).not.toHaveBeenCalled();
      expect(wrapper.querySelector('pre, code')).not.toBeNull();
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('passes shared runtime options to read-only inline code rendering', () => {
    class CustomQuestion extends CodeQuestion {
      getCodingLanguage() {
        return 'python';
      }

      getCodeContainerOptions() {
        return {
          codeMirrorCdnUrl: 'https://cdn.example/codemirror/',
          markdownCdnUrl: 'https://cdn.example/markdown/',
          mermaidCdnUrl: 'https://cdn.example/mermaid/',
        };
      }
    }

    const question = new CustomQuestion({}, 1);
    const originalMarkdown = H5P.Markdown;
    const markdownCalls = [];

    H5P.Markdown = class MarkdownMock {
      constructor(markdown, options) {
        markdownCalls.push({ markdown, options });
      }

      getMarkdownDiv() {
        return document.createElement('div');
      }
    };

    try {
      question.renderCodeContent(document.createElement('div'), {
        code: 'print(1)',
        options: {
          showEditor: false,
        },
      }, 0);

      expect(markdownCalls[0].markdown).toBe('```python\nprint(1)\n```');
      expect(markdownCalls[0].options).toEqual({
        codeMirrorCdnUrl: 'https://cdn.example/codemirror/',
        markdownCdnUrl: 'https://cdn.example/markdown/',
        mermaidCdnUrl: 'https://cdn.example/mermaid/',
      });
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('shows fallback text and resizes when markdown content rendering fails', async () => {
    const question = new CodeQuestion({}, 1);
    question.resizeActionHandler = vi.fn();
    const container = document.createElement('div');

    question.appendResolvedMarkdown(container, {
      text: 'Visible fallback',
      getMarkdownDiv: () => Promise.reject(new Error('markdown unavailable')),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.querySelector('.markdown-fallback')?.textContent).toBe('Visible fallback');
    expect(question.resizeActionHandler).toHaveBeenCalledTimes(1);
  });

  it('uses built-in multiple choice grading without creating a code tester', () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'Wrong', correct: false },
            { text: 'Correct', correct: true },
          ],
        },
      },
    }, 1);

    expect(mocks.createTester).not.toHaveBeenCalled();
    expect(question.isMultipleChoiceQuestion()).toBe(true);
    expect(question.codeTester).toBeNull();
    expect(question.hasCheckButton).toBe(true);
    expect(question.hasRunButton).toBe(false);
    expect(question.getMaxScore()).toBe(1);

    question.selectedChoices.add('choice_1');

    expect(question.getScore()).toBe(1);
    expect(question.success()).toBe(true);
  });

  it('disables code-test grading for text-only content defensively', () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'ioTestCases',
      },
    }, 1);

    expect(question.gradingMethod).toBeNull();
    expect(question.codeTester).toBeNull();
    expect(question.hasCheckButton).toBe(false);
    expect(question.hasRunButton).toBe(true);
  });

  it('requires an exact selected set for multiple-answer choices', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          allowMultiple: true,
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: true },
            { text: 'C', correct: false },
          ],
        },
      },
    }, 1);

    question.selectedChoices.add('choice_0');
    expect(question.getScore()).toBe(0);

    question.selectedChoices.add('choice_1');
    expect(question.getScore()).toBe(1);

    question.selectedChoices.add('choice_2');
    expect(question.getScore()).toBe(0);
  });

  it('renders multiple choice answers as markdown and restores selected choices', () => {
    const originalMarkdown = H5P.Markdown;
    const markdownCalls = [];
    H5P.Markdown = class MarkdownMock {
      constructor(markdown, options) {
        markdownCalls.push({ markdown, options });
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: '```python\nprint(1)\n```', correct: true },
            { text: '```mermaid\nclassDiagram\nA <|-- B\n```', correct: false },
          ],
        },
      },
    }, 1, {
      previousState: {
        selectedChoices: ['choice_0'],
      },
    });
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    try {
      question.registerDomElements();

      const inputs = question.parentDiv.querySelectorAll('.codequestion-multiple-choice input');
      expect(inputs).toHaveLength(2);
      expect(inputs[0].type).toBe('radio');
      expect(inputs[0].checked).toBe(true);
      expect(question.getAnswerGiven()).toBe(true);

      inputs[1].checked = true;
      inputs[1].dispatchEvent(new Event('change'));

      expect(question.getAnswerGiven()).toBe(true);
      expect(question.getSelectedChoiceIds()).toEqual(['choice_1']);
      expect(markdownCalls.map((call) => call.markdown)).toEqual([
        '```python\nprint(1)\n```',
        '```mermaid\nclassDiagram\nA <|-- B\n```',
      ]);
      expect(question.addButton).toHaveBeenCalledWith(
        'check-answer',
        expect.any(String),
        expect.any(Function),
      );
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('shows how many selected multiple choice answers were correct only after an attempt was checked', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          allowMultiple: true,
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
            { text: 'C', correct: false },
            { text: 'D', correct: true },
          ],
        },
      },
    }, 1);
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    try {
      question.registerDomElements();

      const countHint = question.parentDiv.querySelector('.codequestion-multiple-choice__count');
      expect(countHint?.textContent).toBe(
        '0 of your 0 selected answers were correct. 2 correct answers are missing.',
      );
      expect(countHint?.hidden).toBe(true);

      question.selectedChoices.add('choice_0');
      question.selectedChoices.add('choice_1');
      question.selectedChoices.add('choice_3');
      question.multipleChoiceMode.applyFeedback();

      expect(countHint?.textContent).toBe(
        '2 of your 3 selected answers were correct. 0 correct answers are missing.',
      );
      expect(countHint?.hidden).toBe(false);

      question.multipleChoiceMode.reset();

      expect(countHint?.hidden).toBe(true);
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('persists multiple choice state and exposes choice xAPI metadata', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          allowMultiple: true,
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
            { text: 'C', correct: true },
          ],
        },
      },
    }, 1);

    question.selectedChoices.add('choice_0');
    question.selectedChoices.add('choice_2');

    expect(question.getState()).toEqual({
      selectedChoices: ['choice_0', 'choice_2'],
    });
    expect(question.buildResultStatement().response).toBe('choice_0[,]choice_2');
    expect(question.getxAPIDefinition()).toMatchObject({
      interactionType: 'choice',
      correctResponsesPattern: ['choice_0[,]choice_2'],
      choices: [
        { id: 'choice_0' },
        { id: 'choice_1' },
        { id: 'choice_2' },
      ],
    });
  });

  it('sends multiple choice answered before completed during check', async () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
          ],
        },
      },
    }, 1);
    const events = [];
    question.sendAttemptedEvent = vi.fn(() => events.push('attempted'));
    question.sendAnsweredEvent = vi.fn(() => events.push('answered'));
    question.sendCompletedEvent = vi.fn(() => events.push('completed'));
    question.applyScoreFeedback = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();

    await question.checkAction();

    expect(events).toEqual(['attempted', 'answered', 'completed']);
  });

  it('does not expose an empty correct response pattern for invalid multiple choice setup', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'A', correct: false },
            { text: 'B', correct: false },
          ],
        },
      },
    }, 1);

    expect(question.getScore()).toBe(0);
    expect(question.getxAPIDefinition()).toMatchObject({
      interactionType: 'choice',
      correctResponsesPattern: [],
    });
  });

  it('builds xAPI choices/items for subclasses without relying on the multipleChoice/sortQuestion compat getters', () => {
    // Content types like H5P.PythonQuestion extend CodeQuestion across a
    // library boundary. Depending on the host's build/inheritance setup,
    // the `multipleChoice`/`sortQuestion` compatibility getters (added for
    // external callers, see the getter block below getxAPIDefinition) are
    // not guaranteed to resolve on such subclasses, so getxAPIDefinition
    // must read multipleChoiceMode/sortItemsMode directly instead. Simulate
    // that failure mode explicitly rather than relying on it happening to
    // reproduce under Node's native class semantics.
    class SubclassQuestion extends CodeQuestion {}
    Object.defineProperty(SubclassQuestion.prototype, 'multipleChoice', { get: () => undefined, configurable: true });
    Object.defineProperty(SubclassQuestion.prototype, 'sortQuestion', { get: () => undefined, configurable: true });

    const multipleChoiceQuestion = new SubclassQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
          ],
        },
      },
    }, 1);

    expect(multipleChoiceQuestion.getxAPIDefinition()).toMatchObject({
      choices: [{ id: 'choice_0' }, { id: 'choice_1' }],
    });

    const sortQuestion = new SubclassQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [{ text: 'First' }, { text: 'Second' }],
        },
      },
    }, 1);

    expect(sortQuestion.getxAPIDefinition()).toMatchObject({
      choices: [{ id: 'item_0' }, { id: 'item_1' }],
    });
  });

  it('adds a hidden retry button and swaps it in after checking a multiple choice answer', async () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
          ],
        },
      },
    }, 1);

    const addButtonCalls = [];
    question.addButton = vi.fn((id, text, clicked, visible) => {
      addButtonCalls.push({ id, visible });
    });
    question.showButton = vi.fn();
    question.hideButton = vi.fn();
    question.sendAttemptedEvent = vi.fn();
    question.sendAnsweredEvent = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.applyScoreFeedback = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();

    question.addButtons();

    expect(addButtonCalls).toContainEqual({ id: 'retry', visible: false });

    await question.checkAction();

    expect(question.hideButton).toHaveBeenCalledWith('check-answer');
    expect(question.showButton).toHaveBeenCalledWith('retry');
  });

  it('does not add a retry button when behaviour.enableRetry is disabled', () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      behaviour: { enableRetry: false },
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
          ],
        },
      },
    }, 1);

    question.addButton = vi.fn();

    question.addButtons();

    expect(question.addButton).not.toHaveBeenCalledWith(
      'retry',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('adds a visible reset button for assignment tasks instead of a hidden retry button', () => {
    const question = new CodeQuestion({
      editorSettings: { startingCode: 'print(1)' },
      gradingSettings: {
        gradingMethod: 'ioTestCases',
        targetCode: 'print(1)',
        testCases: [{ input: '', expectedOutput: '1' }],
      },
    }, 1);

    const addButtonCalls = [];
    question.addButton = vi.fn((id, text, clicked, visible) => {
      addButtonCalls.push({ id, visible });
    });

    question.addButtons();

    expect(addButtonCalls).toContainEqual({ id: 'reset-task', visible: true });
    expect(addButtonCalls).not.toContainEqual(expect.objectContaining({ id: 'retry' }));
  });

  it('adds a reset button for assignment tasks without grading', () => {
    const question = new CodeQuestion({
      editorSettings: { startingCode: 'print(1)' },
    }, 1);

    const addButtonCalls = [];
    question.addButton = vi.fn((id, text, clicked, visible) => {
      addButtonCalls.push({ id, visible });
    });

    question.renderButtonsAndTestCases();

    expect(addButtonCalls).toContainEqual({ id: 'reset-task', visible: true });
  });

  it('guards the reset button with a confirmation dialog', () => {
    const question = new CodeQuestion({
      editorSettings: { startingCode: 'print(1)' },
    }, 1);

    question.addButton = vi.fn();
    question.renderButtonsAndTestCases();

    const resetCall = question.addButton.mock.calls.find(([id]) => id === 'reset-task');
    const confirmationDialog = resetCall?.[5]?.confirmationDialog;

    expect(confirmationDialog?.enable).toBe(true);
    expect(confirmationDialog?.instance).toBe(question);
    expect(confirmationDialog?.l10n).toEqual({
      header: 'Reset task?',
      body: expect.stringContaining('cannot be undone'),
      cancelLabel: 'Cancel',
      confirmLabel: 'Reset',
    });
  });

  it('keeps the reset button when behaviour.enableRetry is disabled', () => {
    const question = new CodeQuestion({
      behaviour: { enableRetry: false },
      editorSettings: { startingCode: 'print(1)' },
    }, 1);

    question.addButton = vi.fn();

    question.renderButtonsAndTestCases();

    expect(question.addButton).toHaveBeenCalledWith(
      'reset-task',
      expect.anything(),
      expect.any(Function),
      true,
      expect.anything(),
      expect.anything(),
    );
  });

  it('only resets the workspace after a graded attempt when retrying is disabled', () => {
    const question = new CodeQuestion({
      behaviour: { enableRetry: false },
      editorSettings: { startingCode: 'print(1)' },
    }, 1);

    question.answerGiven = true;
    question.resetWorkspace = vi.fn();
    question.resetTask = vi.fn();
    question.resizeActionHandler = vi.fn();

    question.resetTaskFromButton();

    expect(question.resetWorkspace).toHaveBeenCalledTimes(1);
    expect(question.resetTask).not.toHaveBeenCalled();
    expect(question.answerGiven).toBe(true);
  });

  it('keeps the check button visible after checking an assignment task', () => {
    const question = new CodeQuestion({
      editorSettings: { startingCode: 'print(1)' },
      gradingSettings: {
        gradingMethod: 'ioTestCases',
        targetCode: 'print(1)',
        testCases: [{ input: '', expectedOutput: '1' }],
      },
    }, 1);

    question.hideButton = vi.fn();
    question.showButton = vi.fn();

    question.showRetryAfterCheck();

    expect(question.hideButton).not.toHaveBeenCalledWith('check-answer');
  });

  it('hides the check button after checking an assignment task when retrying is disabled', () => {
    const question = new CodeQuestion({
      behaviour: { enableRetry: false },
      editorSettings: { startingCode: 'print(1)' },
      gradingSettings: {
        gradingMethod: 'ioTestCases',
        targetCode: 'print(1)',
        testCases: [{ input: '', expectedOutput: '1' }],
      },
    }, 1);

    question.hideButton = vi.fn();
    question.showButton = vi.fn();

    question.showRetryAfterCheck();

    expect(question.hideButton).toHaveBeenCalledWith('check-answer');
  });

  it('disables the reset button and ignores reset clicks while an answer is being checked', () => {
    const question = new CodeQuestion({}, 1);
    const root = document.createElement('div');
    root.className = 'h5p-question';
    const content = document.createElement('div');
    const buttons = document.createElement('div');
    const checkButton = document.createElement('button');
    checkButton.className = 'h5p-question-check-answer';
    const resetButton = document.createElement('button');
    resetButton.className = 'h5p-question-reset-task';
    buttons.append(checkButton, resetButton);
    content.append(question.parentDiv);
    root.append(content, buttons);

    question.resetTask = vi.fn();

    question.setCheckAnswerBusyState(true);
    question.resetTaskFromButton();

    expect(checkButton.disabled).toBe(true);
    expect(resetButton.disabled).toBe(true);
    expect(question.resetTask).not.toHaveBeenCalled();

    question.setCheckAnswerBusyState(false);
    question.resetTaskFromButton();

    expect(resetButton.disabled).toBe(false);
    expect(question.resetTask).toHaveBeenCalledTimes(1);
  });

  it('stops running programs in all editors before resetting', () => {
    const question = new CodeQuestion({}, 1);
    const running = { isRunning: () => true, isPaused: () => false };
    const idle = { isRunning: () => false, isPaused: () => false };

    question.removeFeedback = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();
    question.resizeActionHandler = vi.fn();
    question.codeContainer = {
      getStateManager: () => running,
      stop: vi.fn(),
      setCode: vi.fn(),
    };
    const inlineContainer = {
      getStateManager: () => idle,
      stop: vi.fn(),
    };
    question.codeContainers.set('inline', inlineContainer);

    question.resetTask();

    expect(question.codeContainer.stop).toHaveBeenCalledTimes(1);
    expect(inlineContainer.stop).not.toHaveBeenCalled();
  });

  it('does not delete the parent state when embedded as sub-content', () => {
    const question = new CodeQuestion({}, 1);
    const deleteUserData = vi.fn();
    globalThis.H5P.deleteUserData = deleteUserData;
    question.subContentId = 'sub-1';
    question.codeContainer = { clearWorkspaceAutosave: vi.fn(() => Promise.resolve()) };

    try {
      question.clearPersistedState();

      expect(question.codeContainer.clearWorkspaceAutosave).toHaveBeenCalledTimes(1);
      expect(deleteUserData).not.toHaveBeenCalled();
    }
    finally {
      delete globalThis.H5P.deleteUserData;
    }
  });

  it('restores the default workspace snapshot and clears persisted state in resetTask', () => {
    const question = new CodeQuestion({}, 1);
    const defaultSnapshot = { files: [{ name: 'main.py', code: 'print(1)' }] };
    const setWorkspaceSnapshot = vi.fn();
    const scheduleWorkspaceAutosave = vi.fn();
    const deleteUserData = vi.fn();
    globalThis.H5P.deleteUserData = deleteUserData;

    question.removeFeedback = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();
    question.resizeActionHandler = vi.fn();
    question.codeTester = { reset: vi.fn() };
    question.codeContainer = {
      getDefaultWorkspaceSnapshot: vi.fn(() => defaultSnapshot),
      setWorkspaceSnapshot,
      setCode: vi.fn(),
      reset: vi.fn(),
      scheduleWorkspaceAutosave,
    };

    try {
      question.resetTask();

      expect(setWorkspaceSnapshot).toHaveBeenCalledWith(defaultSnapshot);
      expect(question.codeContainer.setCode).not.toHaveBeenCalled();
      expect(scheduleWorkspaceAutosave).toHaveBeenCalledTimes(1);
      expect(deleteUserData).toHaveBeenCalledWith(1, 'state', 0);
    }
    finally {
      delete globalThis.H5P.deleteUserData;
    }
  });

  it('exposes getState as the H5P framework hook getCurrentState', () => {
    const question = new CodeQuestion({}, 1);
    const state = { assignmentState: { workspaceSnapshot: { files: [] } } };
    question.getState = vi.fn(() => state);

    expect(question.getCurrentState()).toBe(state);
    expect(question.getState).toHaveBeenCalledTimes(1);
  });

  it('locks multiple choice options after checking without marking correct/incorrect', async () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    try {
      const question = new CodeQuestion({
        contentType: 'text_only',
        gradingSettings: {
          gradingMethod: 'multipleChoice',
          multipleChoice: {
            allowMultiple: true,
            choices: [
              { text: 'A', correct: true },
              { text: 'B', correct: false },
            ],
          },
        },
      }, 1);
      question.setContent = vi.fn();
      question.addButton = vi.fn();
      question.showButton = vi.fn();
      question.hideButton = vi.fn();
      question.removeFeedback = vi.fn();
      question.resizeActionHandler = vi.fn();
      question.sendAttemptedEvent = vi.fn();
      question.sendAnsweredEvent = vi.fn();
      question.sendCompletedEvent = vi.fn();
      question.applyScoreFeedback = vi.fn();
      question.scheduleEvaluationFrameSync = vi.fn();

      question.registerDomElements();

      const options = question.parentDiv.querySelectorAll('.codequestion-choice');
      options[0].querySelector('input').checked = true;
      options[0].querySelector('input').dispatchEvent(new Event('change'));
      options[1].querySelector('input').checked = true;
      options[1].querySelector('input').dispatchEvent(new Event('change'));

      await question.checkAction();

      // Individual options are never marked as correct/incorrect so a
      // failed attempt cannot disclose the answer key; only the count
      // hint is revealed.
      const countHint = question.parentDiv.querySelector('.codequestion-multiple-choice__count');
      expect(options[0].classList.contains('codequestion-choice--correct')).toBe(false);
      expect(options[1].classList.contains('codequestion-choice--incorrect')).toBe(false);
      expect(countHint?.hidden).toBe(false);
      expect(question.multipleChoiceFieldset.disabled).toBe(true);

      question.resetTask();

      expect(question.multipleChoiceFieldset.disabled).toBe(false);
      expect(countHint?.hidden).toBe(true);
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('keeps the original answer order when shuffling is disabled', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
          ],
        },
      },
    }, 1);

    expect(question.getDisplayedChoices().map((choice) => choice.id)).toEqual([
      'choice_0',
      'choice_1',
    ]);
  });

  it('shuffles the multiple choice display order without changing choice identity', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          shuffleAnswers: true,
          choices: [
            { text: 'A', correct: true },
            { text: 'B', correct: false },
            { text: 'C', correct: false },
          ],
        },
      },
    }, 1);

    const displayedIds = question.getDisplayedChoices().map((choice) => choice.id);

    expect(displayedIds.slice().sort()).toEqual(['choice_0', 'choice_1', 'choice_2']);
    // Correctness/xAPI reporting must stay tied to the original id, not the
    // shuffled display position.
    expect(question.getCorrectChoiceIds()).toEqual(['choice_0']);
  });

  it('warns when no answer option is marked correct', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const question = new CodeQuestion({
        gradingSettings: {
          gradingMethod: 'multipleChoice',
          multipleChoice: {
            choices: [
              { text: 'A', correct: false },
              { text: 'B', correct: false },
            ],
          },
        },
      }, 1);

      expect(question.isMultipleChoiceQuestion()).toBe(true);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('never be answered correctly'));
    }
    finally {
      warnSpy.mockRestore();
    }
  });

  it('uses checkboxes when several choices are correct even if allowMultiple is false', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    try {
      const question = new CodeQuestion({
        contentType: 'text_only',
        gradingSettings: {
          gradingMethod: 'multipleChoice',
          multipleChoice: {
            allowMultiple: false,
            choices: [
              { text: 'A', correct: true },
              { text: 'B', correct: true },
            ],
          },
        },
      }, 1);
      question.setContent = vi.fn();
      question.addButton = vi.fn();

      expect(question.isMultipleChoiceQuestion()).toBe(true);
      expect(question.multipleChoice.allowMultiple).toBe(true);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Allow multiple correct answers'),
      );

      question.registerDomElements();

      const inputs = question.parentDiv.querySelectorAll('.codequestion-multiple-choice input');
      expect([...inputs].map((input) => input.type)).toEqual(['checkbox', 'checkbox']);

      inputs[0].checked = true;
      inputs[0].dispatchEvent(new Event('change'));
      inputs[1].checked = true;
      inputs[1].dispatchEvent(new Event('change'));

      expect(question.getScore()).toBe(1);
      expect(question.success()).toBe(true);
    }
    finally {
      H5P.Markdown = originalMarkdown;
      warnSpy.mockRestore();
    }
  });

  it('uses built-in sort grading without creating a code tester', () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1);

    expect(mocks.createTester).not.toHaveBeenCalled();
    expect(question.isSortQuestion()).toBe(true);
    expect(question.codeTester).toBeNull();
    expect(question.hasCheckButton).toBe(true);
    expect(question.hasRunButton).toBe(false);
    expect(question.getMaxScore()).toBe(1);
    expect(question.currentSortOrder.sort()).toEqual(['item_0', 'item_1', 'item_2']);
  });

  it('reports and saves the sort order after H5P flattened the prototype', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: { items: [{ text: 'First' }, { text: 'Second' }] },
      },
    }, 1);
    question.sortItemsMode.currentSortOrder = ['item_1', 'item_0'];
    question.answerGiven = true;
    // H5P replaces the prototype with a jQuery.extend copy, which loses the
    // non-enumerable class accessors.
    Object.defineProperty(question, 'currentSortOrder', { value: undefined });

    expect(question.xapiReporter.getResponse()).toBe('item_1[,]item_0');
    expect(question.getState().sortOrder).toEqual(['item_1', 'item_0']);
  });

  it('reorders sort items via touch pointer events, not for mouse or buttons', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    try {
      const question = new CodeQuestion({
        contentType: 'text_only',
        gradingSettings: {
          gradingMethod: 'sortItems',
          sortItems: { items: [{ text: 'First' }, { text: 'Second' }, { text: 'Third' }] },
        },
      }, 1);
      question.setContent = vi.fn();
      question.addButton = vi.fn();
      question.registerDomElements();
      const mode = question.sortItemsMode;
      mode.currentSortOrder = ['item_0', 'item_1', 'item_2'];

      const itemOf = (id) => mode.sortItemElements.get(id);
      const pointerEvent = (type, x, y, target) => {
        const event = new window.Event(type, { bubbles: true });
        event.pointerType = 'touch';
        event.clientX = x;
        event.clientY = y;
        if (target) {
          Object.defineProperty(event, 'target', { value: target });
        }
        return event;
      };

      mode.handlePointerDown(Object.assign(pointerEvent('pointerdown', 5, 100), { pointerType: 'mouse' }), 'item_2');
      expect(mode.pointerDrag).toBeNull();

      mode.handlePointerDown(pointerEvent('pointerdown', 5, 100, itemOf('item_2').querySelector('button')), 'item_2');
      expect(mode.pointerDrag).toBeNull();

      const original = document.elementFromPoint;
      document.elementFromPoint = () => itemOf('item_0');
      try {
        mode.handlePointerDown(pointerEvent('pointerdown', 5, 100, itemOf('item_2')), 'item_2');
        window.dispatchEvent(pointerEvent('pointermove', 5, 20));
        expect(mode.currentSortOrder).toEqual(['item_2', 'item_0', 'item_1']);
        expect(question.getAnswerGiven()).toBe(false);

        window.dispatchEvent(pointerEvent('pointerup', 5, 20));
        expect(question.getAnswerGiven()).toBe(true);
        expect(mode.pointerDrag).toBeNull();
      }
      finally {
        document.elementFromPoint = original;
      }
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('requires the exact original order for sort grading', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1);

    question.currentSortOrder = ['item_0', 'item_2', 'item_1'];
    expect(question.getScore()).toBe(0);
    expect(question.success()).toBe(false);

    question.currentSortOrder = ['item_0', 'item_1', 'item_2'];
    expect(question.getScore()).toBe(1);
    expect(question.success()).toBe(true);
  });

  it('renders sort items as markdown and allows reordering via move buttons', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1);
    // Pin a deterministic initial order for the assertions below.
    question.currentSortOrder = ['item_0', 'item_1', 'item_2'];
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    try {
      question.registerDomElements();

      const items = question.parentDiv.querySelectorAll('.codequestion-sort-item');
      expect(items).toHaveLength(3);
      expect(question.getAnswerGiven()).toBe(false);

      items[0].querySelector('.codequestion-sort-item__move--down').click();

      expect(question.currentSortOrder).toEqual(['item_1', 'item_0', 'item_2']);
      expect(question.getAnswerGiven()).toBe(true);

      const reorderedItems = question.parentDiv.querySelectorAll('.codequestion-sort-item');
      expect(reorderedItems[0].dataset.itemId).toBe('item_1');
      expect(reorderedItems[1].dataset.itemId).toBe('item_0');
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('shows the authored explanation after checking a sort question', () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [{ text: 'First' }, { text: 'Second' }],
          explanation: 'Reihenfolge erklaert',
        },
      },
    }, 1);

    expect(question.sortItemsMode.settings.explanation).toBe('Reihenfolge erklaert');
  });

  it('persists sort order state and exposes sequencing xAPI metadata', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
          ],
        },
      },
    }, 1);

    question.currentSortOrder = ['item_1', 'item_0'];
    question.answerGiven = true;

    expect(question.getState()).toEqual({
      sortOrder: ['item_1', 'item_0'],
    });
    expect(question.buildResultStatement().response).toBe('item_1[,]item_0');
    expect(question.getxAPIDefinition()).toMatchObject({
      interactionType: 'sequencing',
      correctResponsesPattern: ['item_0[,]item_1'],
      choices: [
        { id: 'item_0' },
        { id: 'item_1' },
      ],
    });
  });

  it('sends sort answered before completed during check', async () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
          ],
        },
      },
    }, 1);
    const events = [];
    question.sendAttemptedEvent = vi.fn(() => events.push('attempted'));
    question.sendAnsweredEvent = vi.fn(() => events.push('answered'));
    question.sendCompletedEvent = vi.fn(() => events.push('completed'));
    question.applyScoreFeedback = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();

    await question.checkAction();

    expect(events).toEqual(['attempted', 'answered', 'completed']);
  });

  it('restores a valid persisted sort order across reloads', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1, {
      previousState: {
        sortOrder: ['item_2', 'item_0', 'item_1'],
      },
    });

    expect(question.currentSortOrder).toEqual(['item_2', 'item_0', 'item_1']);
    expect(question.getAnswerGiven()).toBe(true);
  });

  it('falls back to a fresh shuffle when the persisted sort order no longer matches the items', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1, {
      previousState: {
        // Stale: missing item_2, e.g. items were edited after the learner started.
        sortOrder: ['item_0', 'item_1'],
      },
    });

    expect(question.currentSortOrder.slice().sort()).toEqual(['item_0', 'item_1', 'item_2']);
  });

  it('re-shuffles the sort order and clears feedback on retry', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
          ],
        },
      },
    }, 1);
    question.showButton = vi.fn();
    question.hideButton = vi.fn();
    question.removeFeedback = vi.fn();
    question.resizeActionHandler = vi.fn();

    question.currentSortOrder = ['item_0', 'item_1'];
    question.answerGiven = true;
    question.setSortLocked(true);

    question.resetTask();

    expect(question.answerGiven).toBe(false);
    expect(question.currentSortOrder.slice().sort()).toEqual(['item_0', 'item_1']);
  });

  it('warns when sort grading is configured with fewer than two items', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const question = new CodeQuestion({
        gradingSettings: {
          gradingMethod: 'sortItems',
          sortItems: {
            items: [
              { text: 'Only one' },
            ],
          },
        },
      }, 1);

      expect(question.isSortQuestion()).toBe(true);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('needs at least two items'),
      );
    }
    finally {
      warnSpy.mockRestore();
    }
  });

  it('filters out blank sort items configured by the author', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: '   ' },
            { text: 'Second' },
          ],
        },
      },
    }, 1);

    expect(question.sortQuestion.items.map((item) => item.text)).toEqual(['First', 'Second']);
  });

  it('does not move a sort item past the first or last position', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1);

    question.currentSortOrder = ['item_0', 'item_1', 'item_2'];
    question.answerGiven = false;

    question.moveSortItem('item_0', -1);
    expect(question.currentSortOrder).toEqual(['item_0', 'item_1', 'item_2']);
    expect(question.answerGiven).toBe(false);

    question.moveSortItem('item_2', 1);
    expect(question.currentSortOrder).toEqual(['item_0', 'item_1', 'item_2']);
    expect(question.answerGiven).toBe(false);
  });

  it('falls back to a fresh shuffle when the persisted sort order has duplicate ids', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1, {
      previousState: {
        sortOrder: ['item_0', 'item_0', 'item_2'],
      },
    });

    expect(question.currentSortOrder.slice().sort()).toEqual(['item_0', 'item_1', 'item_2']);
  });

  it('reorders items via drag and drop and clears drag state on drop', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1);
    question.currentSortOrder = ['item_0', 'item_1', 'item_2'];
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    try {
      question.registerDomElements();

      const items = question.parentDiv.querySelectorAll('.codequestion-sort-item');
      const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };

      question.handleSortDragStart({ dataTransfer, currentTarget: items[2] }, 'item_2');
      expect(items[2].classList.contains('is-dragging')).toBe(true);

      question.handleSortDragOver({ preventDefault: vi.fn(), dataTransfer }, 'item_0');
      expect(question.currentSortOrder).toEqual(['item_2', 'item_0', 'item_1']);

      question.handleSortDrop({ preventDefault: vi.fn() });
      expect(question.getAnswerGiven()).toBe(true);

      question.handleSortDragEnd();
      expect(question.draggedSortItemId).toBeNull();
      expect(question.parentDiv.querySelectorAll('.is-dragging')).toHaveLength(0);
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('marks items as correct/incorrect after checking the sort answer', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: {
          items: [
            { text: 'First' },
            { text: 'Second' },
            { text: 'Third' },
          ],
        },
      },
    }, 1);
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    try {
      question.registerDomElements();
      question.currentSortOrder = ['item_0', 'item_2', 'item_1'];

      question.applySortFeedback();

      const byId = (id) => question.sortItemElements.get(id);
      expect(byId('item_0').classList.contains('codequestion-sort-item--correct')).toBe(true);
      expect(byId('item_2').classList.contains('codequestion-sort-item--incorrect')).toBe(true);
      expect(byId('item_1').classList.contains('codequestion-sort-item--incorrect')).toBe(true);
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });
});

describe('Parsons grading', () => {
  const createParsonsQuestion = (extraParams = {}, extras = {}) => new CodeQuestion({
    contentType: 'text_only',
    gradingSettings: {
      gradingMethod: 'parsons',
      parsons: {
        lines: [
          { code: 'total = 0' },
          { code: 'for number in numbers:' },
          { code: '    total += number' },
          { code: 'print(total)' },
        ],
      },
      ...extraParams.gradingSettings,
    },
    ...extraParams,
  }, 1, extras);

  it('uses built-in Parsons grading without creating a code tester', () => {
    const question = createParsonsQuestion();

    expect(mocks.createTester).not.toHaveBeenCalled();
    expect(question.isParsonsQuestion()).toBe(true);
    expect(question.codeTester).toBeNull();
    expect(question.hasCheckButton).toBe(true);
    expect(question.hasRunButton).toBe(false);
    expect(question.getMaxScore()).toBe(1);
    expect(question.parsonsMode.currentParsonsOrder.sort())
      .toEqual(['line_0', 'line_1', 'line_2', 'line_3']);
  });

  it('decodes HTML entities that Moodle stores in Parsons code lines', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'for zahl in zahlen:' },
            { code: '    if zahl &gt; groesste and a &amp;&amp; b:' },
          ],
        },
      },
    });

    expect(question.parsonsMode.settings.lines.map((line) => line.code)).toEqual([
      'for zahl in zahlen:',
      '    if zahl > groesste and a && b:',
    ]);
  });

  it('requires the exact authored order for Parsons grading', () => {
    const question = createParsonsQuestion();

    question.parsonsMode.currentParsonsOrder = ['line_0', 'line_2', 'line_1', 'line_3'];
    expect(question.getScore()).toBe(0);
    expect(question.success()).toBe(false);

    question.parsonsMode.currentParsonsOrder = ['line_0', 'line_1', 'line_2', 'line_3'];
    expect(question.getScore()).toBe(1);
    expect(question.success()).toBe(true);
  });

  it('never hands out the solved order, on start and on retry', () => {
    const twoLines = {
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: { lines: [{ code: 'a = 1' }, { code: 'b = 2' }] },
      },
    };

    for (let run = 0; run < 40; run += 1) {
      const question = createParsonsQuestion(twoLines);
      expect(question.parsonsMode.hasCorrectOrder()).toBe(false);
      question.parsonsMode.reset();
      expect(question.parsonsMode.hasCorrectOrder()).toBe(false);
    }
  });

  it('still shuffles varied arrangements beyond the solved one', () => {
    const fourLines = {
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1' },
            { code: 'b = 2' },
            { code: 'c = 3' },
            { code: 'print(a, b, c)' },
          ],
        },
      },
    };
    const seen = new Set();

    for (let run = 0; run < 40; run += 1) {
      const question = createParsonsQuestion(fourLines);
      expect(question.parsonsMode.hasCorrectOrder()).toBe(false);
      seen.add(question.parsonsMode.currentParsonsOrder.join());
    }

    expect(seen.size).toBeGreaterThan(1);
  });

  it('accepts identical code lines in either order', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: { lines: [{ code: '    pass' }, { code: '    pass' }] },
      },
    });

    question.parsonsMode.currentParsonsOrder = ['line_1', 'line_0'];

    expect(question.parsonsMode.hasCorrectOrder()).toBe(true);
    expect(question.getScore()).toBe(1);
  });

  it('accepts any order inside an interchangeable block but keeps its position', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1', orderGroup: 'block_1' },
            { code: 'b = 2', orderGroup: 'block_1' },
            { code: 'print(a, b)' },
          ],
        },
      },
    });

    question.parsonsMode.currentParsonsOrder = ['line_1', 'line_0', 'line_2'];
    expect(question.parsonsMode.hasCorrectOrder()).toBe(true);
    expect(question.getScore()).toBe(1);

    question.parsonsMode.currentParsonsOrder = ['line_2', 'line_0', 'line_1'];
    expect(question.parsonsMode.hasCorrectOrder()).toBe(false);
    expect(question.getScore()).toBe(0);
  });

  it('shuffles blocks as units and escapes a solved block internally', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1', orderGroup: 'block_1' },
            { code: 'b = 2', orderGroup: 'block_1' },
            { code: 'print(a, b)' },
            { code: 'del a' },
          ],
        },
      },
    });

    const seenBlockOrders = new Set();
    for (let run = 0; run < 20; run += 1) {
      question.parsonsMode.reset();
      const order = question.parsonsMode.currentParsonsOrder;
      const blockPositions = order
        .map((lineId, index) => (['line_0', 'line_1'].includes(lineId) ? index : -1))
        .filter((index) => index >= 0);

      expect(blockPositions).toHaveLength(2);
      expect(Math.abs(blockPositions[1] - blockPositions[0])).toBe(1);
      seenBlockOrders.add(order.filter((lineId) => ['line_0', 'line_1'].includes(lineId)).join());
    }

    expect(seenBlockOrders.size).toBe(2);
  });

  it('marks every member of a correct block as correct', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1', orderGroup: 'block_1' },
            { code: 'b = 2', orderGroup: 'block_1' },
            { code: 'print(a, b)' },
          ],
        },
      },
    });
    question.setContent = vi.fn();
    question.addButton = vi.fn();
    question.registerDomElements();

    question.parsonsMode.currentParsonsOrder = ['line_1', 'line_0', 'line_2'];
    question.parsonsMode.applyFeedback();

    const byId = (id) => question.parsonsMode.parsonsItemElements.get(id);
    expect(byId('line_0').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_1').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_2').classList.contains('codequestion-parsons-item--correct')).toBe(true);
  });

  it('warns when a block label is split over non-adjacent lines', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createParsonsQuestion({
        gradingSettings: {
          gradingMethod: 'parsons',
          parsons: {
            lines: [
              { code: 'a = 1', orderGroup: 'block_1' },
              { code: 'b = 2' },
              { code: 'c = 3', orderGroup: 'block_1' },
            ],
          },
        },
      });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"block_1" is split'));
    }
    finally {
      warn.mockRestore();
    }
  });

  it('accepts a block whose members are textually identical', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: '    pass', orderGroup: 'block_1' },
            { code: '    pass', orderGroup: 'block_1' },
            { code: 'print(1)' },
          ],
        },
      },
    });

    question.parsonsMode.currentParsonsOrder = ['line_1', 'line_0', 'line_2'];

    expect(question.parsonsMode.hasCorrectOrder()).toBe(true);
    expect(question.getScore()).toBe(1);
  });

  it('accepts a persisted order that is valid inside a block', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1', orderGroup: 'block_1' },
            { code: 'b = 2', orderGroup: 'block_1' },
            { code: 'print(a, b)' },
          ],
        },
      },
    }, {
      previousState: { parsonsOrder: ['line_1', 'line_0', 'line_2'] },
    });

    expect(question.parsonsMode.currentParsonsOrder).toEqual(['line_1', 'line_0', 'line_2']);
    expect(question.getAnswerGiven()).toBe(true);
    expect(question.parsonsMode.hasCorrectOrder()).toBe(true);
    expect(question.getScore()).toBe(1);
  });

  it('grades a split label as two independent single-line slots', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const question = createParsonsQuestion({
        gradingSettings: {
          gradingMethod: 'parsons',
          parsons: {
            lines: [
              { code: 'a = 1', orderGroup: 'block_1' },
              { code: 'print(a)' },
              { code: 'c = 3', orderGroup: 'block_1' },
            ],
          },
        },
      });

      expect(question.parsonsMode.slots.map((slot) => slot.ids)).toEqual([
        ['line_0'], ['line_1'], ['line_2'],
      ]);
      question.parsonsMode.currentParsonsOrder = ['line_2', 'line_1', 'line_0'];
      expect(question.parsonsMode.hasCorrectOrder()).toBe(false);
    }
    finally {
      warn.mockRestore();
    }
  });

  it('reports block members in xAPI without leaking the block label', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1', orderGroup: 'block_1' },
            { code: 'b = 2', orderGroup: 'block_1' },
          ],
        },
      },
    });

    const definition = question.getxAPIDefinition();

    expect(definition.correctResponsesPattern).toEqual(['line_0[,]line_1']);
    expect(definition.choices.map((choice) => choice.id)).toEqual(['line_0', 'line_1']);
    // The block label is authoring data and must not end up in the xAPI definition.
    definition.choices.forEach((choice) => {
      expect(Object.keys(choice).sort()).toEqual(['description', 'id']);
    });
    expect(Object.values(definition.choices[0].description)).toEqual(['a = 1', 'a = 1']);
  });

  it('renders code lines with preserved indentation and supports move buttons', () => {
    const question = createParsonsQuestion();
    question.parsonsMode.currentParsonsOrder = ['line_0', 'line_1', 'line_2', 'line_3'];
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();

    const items = question.parentDiv.querySelectorAll('.codequestion-parsons-item');
    expect(items).toHaveLength(4);
    expect(items[2].querySelector('code').textContent).toBe('    total += number');

    items[0].querySelector('.codequestion-parsons-item__move--down').click();

    expect(question.parsonsMode.currentParsonsOrder).toEqual(['line_1', 'line_0', 'line_2', 'line_3']);
    expect(question.getAnswerGiven()).toBe(true);
  });

  it('marks lines as correctly/incorrectly placed after checking', () => {
    const question = createParsonsQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    question.parsonsMode.currentParsonsOrder = ['line_0', 'line_2', 'line_1', 'line_3'];

    question.parsonsMode.applyFeedback();

    const byId = (id) => question.parsonsMode.parsonsItemElements.get(id);
    expect(byId('line_0').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_2').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_1').classList.contains('codequestion-parsons-item--incorrect')).toBe(true);
  });

  it('marks a rotation by its longest correct run instead of by position', () => {
    // Authored A, B, C, D against the arrangement D, A, B, C: position-wise
    // everything is wrong, but only D has to move.
    const question = createParsonsQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    question.parsonsMode.currentParsonsOrder = ['line_3', 'line_0', 'line_1', 'line_2'];

    question.parsonsMode.applyFeedback();

    const byId = (id) => question.parsonsMode.parsonsItemElements.get(id);
    expect(byId('line_0').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_1').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_2').classList.contains('codequestion-parsons-item--correct')).toBe(true);
    expect(byId('line_3').classList.contains('codequestion-parsons-item--incorrect')).toBe(true);
  });

  it('marks a displaced block red as a unit', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [
            { code: 'a = 1', orderGroup: 'block_1' },
            { code: 'b = 2', orderGroup: 'block_1' },
            { code: 'print(a, b)' },
          ],
        },
      },
    });
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    question.parsonsMode.currentParsonsOrder = ['line_2', 'line_0', 'line_1'];

    question.parsonsMode.applyFeedback();

    const byId = (id) => question.parsonsMode.parsonsItemElements.get(id);
    ['line_0', 'line_1', 'line_2'].forEach((id) => {
      expect(byId(id).classList.contains('codequestion-parsons-item--incorrect')).toBe(true);
    });
  });

  it('keeps identical lines interchangeable in feedback', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          lines: [{ code: '    pass' }, { code: '    pass' }, { code: 'print(1)' }],
        },
      },
    });
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    question.parsonsMode.currentParsonsOrder = ['line_1', 'line_0', 'line_2'];

    question.parsonsMode.applyFeedback();

    const byId = (id) => question.parsonsMode.parsonsItemElements.get(id);
    ['line_0', 'line_1', 'line_2'].forEach((id) => {
      expect(byId(id).classList.contains('codequestion-parsons-item--correct')).toBe(true);
    });
  });

  it('persists Parsons order state and exposes sequencing xAPI metadata', () => {
    const question = createParsonsQuestion();

    question.parsonsMode.currentParsonsOrder = ['line_1', 'line_0', 'line_2', 'line_3'];
    question.answerGiven = true;

    expect(question.getState()).toEqual({
      parsonsOrder: ['line_1', 'line_0', 'line_2', 'line_3'],
    });
    expect(question.buildResultStatement().response).toBe('line_1[,]line_0[,]line_2[,]line_3');
    const definition = question.getxAPIDefinition();
    expect(definition.interactionType).toBe('sequencing');
    expect(definition.correctResponsesPattern).toEqual(['line_0[,]line_1[,]line_2[,]line_3']);
    expect(definition.choices).toMatchObject([
      { id: 'line_0' },
      { id: 'line_1' },
      { id: 'line_2' },
      { id: 'line_3' },
    ]);
  });

  it('restores a valid persisted Parsons order across reloads', () => {
    const question = createParsonsQuestion({}, {
      previousState: {
        parsonsOrder: ['line_3', 'line_0', 'line_1', 'line_2'],
      },
    });

    expect(question.parsonsMode.currentParsonsOrder).toEqual(['line_3', 'line_0', 'line_1', 'line_2']);
    expect(question.getAnswerGiven()).toBe(true);
  });

  const createScaffoldQuestion = (extras = {}) => createParsonsQuestion({
    gradingSettings: {
      gradingMethod: 'parsons',
      parsons: {
        lines: [
          { code: 'total = 0' },
          { code: 'for n in numbers:', fixed: true },
          { code: '    total += n' },
          { code: 'print(total)' },
        ],
      },
    },
  }, extras);

  const createDistractorQuestion = (extras = {}) => createParsonsQuestion({
    gradingSettings: {
      gradingMethod: 'parsons',
      parsons: {
        lines: [
          { code: 'total = 0' },
          { code: 'for n in numbers:', fixed: true },
          { code: '    total += n' },
        ],
        distractors: [
          { code: 'total = numbers' },
          { code: 'print(total)' },
        ],
      },
    },
  }, extras);

  it('pins fixed lines in place and shuffles only around them', () => {
    for (let run = 0; run < 40; run += 1) {
      const question = createScaffoldQuestion();
      const order = question.parsonsMode.currentParsonsOrder;

      expect(order).toHaveLength(4);
      expect(new Set(order).size).toBe(4);
      // The fixed loop header never moves off its authored position.
      expect(order.indexOf('line_1')).toBe(1);
      // The movable lines around it are shuffled, the task never starts solved.
      expect(order.join()).not.toBe('line_0,line_1,line_2,line_3');
    }
  });

  it('blocks moving fixed lines and crossing them with the move buttons', () => {
    const question = createScaffoldQuestion();
    const mode = question.parsonsMode;
    mode.currentParsonsOrder = ['line_0', 'line_1', 'line_2', 'line_3'];

    mode.moveItem('line_1', -1);
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_2', 'line_3']);

    mode.moveItem('line_2', -1);
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_2', 'line_3']);

    mode.moveItem('line_3', -1);
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_3', 'line_2']);
  });

  it('lets drag reorder within a segment but never across a fixed line', () => {
    const question = createScaffoldQuestion();
    const mode = question.parsonsMode;
    mode.currentParsonsOrder = ['line_0', 'line_1', 'line_2', 'line_3'];
    const event = () => ({ preventDefault: () => {}, dataTransfer: null });

    mode.draggedParsonsItemId = 'line_3';
    mode.handleDragOver(event(), 'line_0');
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_2', 'line_3']);

    mode.draggedParsonsItemId = 'line_1';
    mode.handleDragOver(event(), 'line_0');
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_2', 'line_3']);

    mode.draggedParsonsItemId = 'line_3';
    mode.handleDragOver(event(), 'line_2');
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_3', 'line_2']);
  });

  it('renders fixed lines without controls and not draggable', () => {
    const question = createScaffoldQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();

    const fixedItem = question.parsonsMode.parsonsItemElements.get('line_1');
    expect(fixedItem.classList.contains('codequestion-parsons-item--fixed')).toBe(true);
    expect(fixedItem.draggable).toBe(false);
    expect(fixedItem.querySelector('.codequestion-parsons-item__move')).toBeNull();
    expect(fixedItem.querySelector('.codequestion-parsons-item__state').textContent).not.toBe('');
  });

  it('warns about fixed lines in blocks and about tasks without movable lines', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createParsonsQuestion({
        gradingSettings: {
          gradingMethod: 'parsons',
          parsons: {
            lines: [
              { code: 'a = 1', fixed: true, orderGroup: 'block_1' },
              { code: 'b = 2', orderGroup: 'block_1' },
            ],
          },
        },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('fixed and part of a block'));

      createParsonsQuestion({
        gradingSettings: {
          gradingMethod: 'parsons',
          parsons: {
            lines: [
              { code: 'a = 1', fixed: true },
              { code: 'b = 2', fixed: true },
            ],
          },
        },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('All Parsons lines are fixed'));
    }
    finally {
      warn.mockRestore();
    }
  });

  it('starts distractor tasks with the scaffold in the program and the rest in the depot', () => {
    const question = createDistractorQuestion();
    const mode = question.parsonsMode;

    expect(mode.currentParsonsOrder).toEqual(['line_1']);
    expect([...mode.currentDepotOrder].sort())
      .toEqual(['distractor_0', 'distractor_1', 'line_0', 'line_2']);
    expect(question.getAnswerGiven()).toBe(false);
  });

  it('inserts depot lines at their segment end and grades the completed program', () => {
    const question = createDistractorQuestion();
    const mode = question.parsonsMode;

    mode.moveToProgram('line_2');
    expect(mode.currentParsonsOrder).toEqual(['line_1', 'line_2']);

    mode.moveToProgram('line_0');
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_2']);
    expect(mode.hasCorrectOrder()).toBe(true);
    expect(question.getScore()).toBe(1);
    expect(question.getAnswerGiven()).toBe(true);

    // A distractor placed in the program breaks the solution.
    mode.moveToProgram('distractor_0');
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1', 'line_2', 'distractor_0']);
    expect(mode.hasCorrectOrder()).toBe(false);
    expect(question.getScore()).toBe(0);

    mode.moveToDepot('distractor_0');
    expect(mode.hasCorrectOrder()).toBe(true);

    // Fixed scaffold lines never leave the program.
    mode.moveToDepot('line_1');
    expect(mode.currentParsonsOrder).toContain('line_1');
  });

  it('marks depot distractors green and solution lines left behind red', () => {
    const question = createDistractorQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    const mode = question.parsonsMode;

    mode.moveToProgram('line_2');
    mode.moveToProgram('line_0');
    mode.applyFeedback();

    const byId = (id) => mode.parsonsItemElements.get(id);
    ['line_0', 'line_1', 'line_2'].forEach((id) => {
      expect(byId(id).classList.contains('codequestion-parsons-item--correct')).toBe(true);
    });
    // Distractors correctly left in the depot count as correct.
    ['distractor_0', 'distractor_1'].forEach((id) => {
      expect(byId(id).classList.contains('codequestion-parsons-item--correct')).toBe(true);
    });

    mode.moveToDepot('line_0');
    mode.applyFeedback();
    expect(byId('line_0').classList.contains('codequestion-parsons-item--incorrect')).toBe(true);
  });

  it('reports distractors as xAPI choices but keeps only the solution as correct', () => {
    const question = createDistractorQuestion();

    const definition = question.getxAPIDefinition();

    expect(definition.choices.map((choice) => choice.id)).toEqual([
      'line_0', 'line_1', 'line_2', 'distractor_0', 'distractor_1',
    ]);
    expect(definition.correctResponsesPattern).toEqual(['line_0[,]line_1[,]line_2']);
  });

  it('persists program and depot for distractor tasks and restores them', () => {
    const question = createDistractorQuestion();
    const mode = question.parsonsMode;

    mode.moveToProgram('line_2');
    const state = question.getState();
    expect(state.parsonsOrder).toEqual(['line_1', 'line_2']);
    expect([...state.parsonsDepot].sort()).toEqual(['distractor_0', 'distractor_1', 'line_0']);

    const reloaded = createDistractorQuestion({
      previousState: {
        parsonsOrder: ['line_1', 'line_2'],
        parsonsDepot: ['line_0', 'distractor_0', 'distractor_1'],
      },
    });
    expect(reloaded.parsonsMode.currentParsonsOrder).toEqual(['line_1', 'line_2']);
    expect(reloaded.parsonsMode.currentDepotOrder)
      .toEqual(['line_0', 'distractor_0', 'distractor_1']);
    expect(reloaded.getAnswerGiven()).toBe(true);
  });

  it('falls back to the scaffold start when the persisted state no longer matches', () => {
    const question = createDistractorQuestion({
      previousState: { parsonsOrder: ['line_0', 'line_1', 'line_2'] },
    });

    expect(question.parsonsMode.currentParsonsOrder).toEqual(['line_1']);
    // The persisted state no longer matches the content (distractors were
    // added later), yet a non-empty persisted attempt still counts as given,
    // consistent with the sort question behaviour.
    expect(question.getAnswerGiven()).toBe(true);
  });

  it('renders a depot area and moves lines between zones via buttons', () => {
    const question = createDistractorQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    const mode = question.parsonsMode;
    const depot = question.parentDiv.querySelector('.codequestion-parsons-depot');

    expect(depot).not.toBeNull();
    expect(depot.querySelectorAll('.codequestion-parsons-item')).toHaveLength(4);

    const item = (id) => mode.parsonsItemElements.get(id);
    item('line_0').querySelector('.codequestion-parsons-item__move--insert').click();
    expect(mode.currentParsonsOrder).toEqual(['line_0', 'line_1']);

    item('line_0').querySelector('.codequestion-parsons-item__move--remove').click();
    expect(mode.currentParsonsOrder).toEqual(['line_1']);
    expect(mode.currentDepotOrder).toContain('line_0');
  });

  it('resets distractor tasks back to the scaffold-and-depot start', () => {
    const question = createDistractorQuestion();
    const mode = question.parsonsMode;

    mode.moveToProgram('line_0');
    mode.moveToProgram('line_2');
    mode.moveToProgram('distractor_0');
    mode.reset();

    expect(mode.currentParsonsOrder).toEqual(['line_1']);
    expect([...mode.currentDepotOrder].sort())
      .toEqual(['distractor_0', 'distractor_1', 'line_0', 'line_2']);
  });

  const createIndentQuestion = (extras = {}) => createParsonsQuestion({
    gradingSettings: {
      gradingMethod: 'parsons',
      parsons: {
        indentationTask: true,
        lines: [
          { code: 'for n in numbers:' },
          { code: '    total += n' },
          { code: 'print(total)' },
        ],
      },
    },
  }, extras);

  it('grades indentation as part of the task when enabled', () => {
    const question = createIndentQuestion();
    const mode = question.parsonsMode;

    expect(mode.indentationTask).toBe(true);
    expect(mode.indentUnit).toBe(4);
    expect(mode.settings.lines.map((line) => line.indentLevel)).toEqual([0, 1, 0]);
    expect(mode.settings.lines.map((line) => line.stripped)).toEqual([
      'for n in numbers:', 'total += n', 'print(total)',
    ]);

    // Correct order but everything at level 0: wrong, the loop body must be indented.
    mode.currentParsonsOrder = ['line_0', 'line_1', 'line_2'];
    expect(mode.hasCorrectOrder()).toBe(false);

    mode.changeIndent('line_1', 1);
    expect(mode.currentIndents.get('line_1')).toBe(1);
    expect(mode.hasCorrectOrder()).toBe(true);
    expect(question.getScore()).toBe(1);

    // Over-indenting is a mistake, clamped at maxIndentLevel.
    mode.changeIndent('line_1', 1);
    mode.changeIndent('line_1', 1);
    expect(mode.currentIndents.get('line_1')).toBe(2);
    expect(mode.hasCorrectOrder()).toBe(false);
    mode.changeIndent('line_1', -1);
    mode.changeIndent('line_1', -1);
    mode.changeIndent('line_1', -1);
    expect(mode.currentIndents.get('line_1')).toBe(0);
    expect(mode.hasCorrectOrder()).toBe(false);
  });

  it('renders stripped code with indent buttons and persists indent levels', () => {
    const question = createIndentQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    question.registerDomElements();
    const mode = question.parsonsMode;

    const body = mode.parsonsItemElements.get('line_1').querySelector('.codequestion-parsons-item__code');
    expect(body.querySelector('code').textContent).toBe('total += n');
    expect(body.style.paddingLeft).toBe('0em');

    mode.parsonsItemElements.get('line_1').querySelector('.codequestion-parsons-item__move--indent').click();
    expect(body.style.paddingLeft).toBe('1.5em');
    expect(question.getAnswerGiven()).toBe(true);

    question.answerGiven = true;
    expect(question.getState()).toEqual({
      parsonsOrder: mode.currentParsonsOrder,
      parsonsIndents: { line_0: 0, line_1: 1, line_2: 0 },
    });

    const reloaded = createIndentQuestion({
      previousState: {
        parsonsOrder: ['line_0', 'line_1', 'line_2'],
        parsonsIndents: { line_0: 0, line_1: 1, line_2: 0 },
      },
    });
    expect(reloaded.parsonsMode.currentIndents.get('line_1')).toBe(1);
    expect(reloaded.parsonsMode.hasCorrectOrder()).toBe(true);

    mode.reset();
    expect(mode.currentIndents.get('line_1')).toBe(0);
    expect(mode.hasCorrectOrder()).toBe(false);
  });

  it('keeps fixed scaffold lines at their authored indent', () => {
    const question = createParsonsQuestion({
      gradingSettings: {
        gradingMethod: 'parsons',
        parsons: {
          indentationTask: true,
          lines: [
            { code: 'if ok:' },
            { code: '    print(1)', fixed: true },
            { code: 'print(2)' },
          ],
        },
      },
    });
    const mode = question.parsonsMode;

    expect(mode.currentIndents.get('line_1')).toBe(1);
    mode.changeIndent('line_1', -1);
    expect(mode.currentIndents.get('line_1')).toBe(1);

    mode.currentParsonsOrder = ['line_0', 'line_1', 'line_2'];
    expect(mode.hasCorrectOrder()).toBe(true);
  });

  it('reorders lines via touch pointer events, not for mouse or buttons', () => {
    const question = createParsonsQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();
    question.registerDomElements();
    const mode = question.parsonsMode;
    mode.currentParsonsOrder = ['line_0', 'line_1', 'line_2', 'line_3'];

    const itemOf = (id) => mode.parsonsItemElements.get(id);
    const pointerEvent = (type, x, y, target) => {
      const event = new window.Event(type, { bubbles: true });
      event.pointerType = 'touch';
      event.clientX = x;
      event.clientY = y;
      if (target) {
        Object.defineProperty(event, 'target', { value: target });
      }
      return event;
    };

    // Mouse pointers keep using native HTML5 drag and drop.
    itemOf('line_3').dispatchEvent(Object.assign(pointerEvent('pointerdown', 5, 100), { pointerType: 'mouse' }));
    expect(mode.pointerDrag).toBeNull();

    // Pressing a button must not start a drag.
    mode.handlePointerDown(pointerEvent('pointerdown', 5, 100, itemOf('line_3').querySelector('button')), 'line_3');
    expect(mode.pointerDrag).toBeNull();

    // A real touch drag moves the line to the hovered position.
    const original = document.elementFromPoint;
    document.elementFromPoint = () => itemOf('line_0');
    try {
      mode.handlePointerDown(pointerEvent('pointerdown', 5, 100, itemOf('line_3')), 'line_3');
      expect(mode.pointerDrag).not.toBeNull();

      window.dispatchEvent(pointerEvent('pointermove', 5, 20));
      expect(mode.currentParsonsOrder).toEqual(['line_3', 'line_0', 'line_1', 'line_2']);
      expect(question.getAnswerGiven()).toBe(false);

      window.dispatchEvent(pointerEvent('pointerup', 5, 20));
      expect(question.getAnswerGiven()).toBe(true);
      expect(mode.pointerDrag).toBeNull();
      expect(mode.draggedParsonsItemId).toBeNull();
    }
    finally {
      document.elementFromPoint = original;
    }
  });

  it('warns when fixed lines leave only one possible arrangement', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // The fixed middle line pins both neighbours into single-slot
      // segments, so the only arrangement is the authored one.
      createParsonsQuestion({
        gradingSettings: {
          gradingMethod: 'parsons',
          parsons: {
            lines: [
              { code: 'a = 1' },
              { code: 'b = 2', fixed: true },
              { code: 'print(a, b)' },
            ],
          },
        },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('starts solved'));
    }
    finally {
      warn.mockRestore();
    }
  });

  it('ends a stale pointer drag when a new one starts without pointerup', () => {
    const question = createParsonsQuestion();
    question.setContent = vi.fn();
    question.addButton = vi.fn();
    question.registerDomElements();
    const mode = question.parsonsMode;

    const pointerEvent = (x, y) => {
      const event = new window.Event('pointerdown', { bubbles: true });
      event.pointerType = 'touch';
      event.clientX = x;
      event.clientY = y;
      return event;
    };

    mode.handlePointerDown(pointerEvent(5, 100), 'line_0');
    expect(mode.pointerDrag?.lineId).toBe('line_0');

    mode.handlePointerDown(pointerEvent(9, 200), 'line_1');
    expect(mode.pointerDrag?.lineId).toBe('line_1');

    window.dispatchEvent(Object.assign(new window.Event('pointerup'), { pointerType: 'touch' }));
    expect(mode.pointerDrag).toBeNull();
    expect(mode.pointerDragCleanup).toBeNull();
  });

  it('reports depot and indent levels as xAPI result extensions when configured', () => {
    const question = createDistractorQuestion();
    question.parsonsMode.moveToProgram('line_2');

    let result = question.buildResultStatement();
    expect(result.response).toBe('line_1[,]line_2');
    expect(result.extensions['https://opencoding.de/xapi/extension/parsons/depot'].split('[,]').sort())
      .toEqual(['distractor_0', 'distractor_1', 'line_0']);
    expect(result.extensions['https://opencoding.de/xapi/extension/parsons/indents']).toBeUndefined();

    const indentQuestion = createIndentQuestion();
    indentQuestion.parsonsMode.changeIndent('line_1', 1);
    result = indentQuestion.buildResultStatement();
    expect(result.extensions['https://opencoding.de/xapi/extension/parsons/indents'])
      .toEqual({ line_0: 0, line_1: 1, line_2: 0 });
    expect(result.extensions['https://opencoding.de/xapi/extension/parsons/depot']).toBeUndefined();

    const plain = createParsonsQuestion();
    result = plain.buildResultStatement();
    expect(result.extensions).toBeUndefined();
  });

  it('sends Parsons answered before completed during check', async () => {
    const question = createParsonsQuestion();
    const events = [];
    question.sendAttemptedEvent = vi.fn(() => events.push('attempted'));
    question.sendAnsweredEvent = vi.fn(() => events.push('answered'));
    question.sendCompletedEvent = vi.fn(() => events.push('completed'));
    question.applyScoreFeedback = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showButton = vi.fn();
    question.hideButton = vi.fn();

    await question.checkAction();

    expect(events).toEqual(['attempted', 'answered', 'completed']);
  });
});

describe('Hint cascade', () => {
  const createHintQuestion = (hintSettings, previousState = undefined) => new CodeQuestion({
    gradingSettings: { gradingMethod: 'ioTestCases' },
    hintSettings,
  }, 1, previousState ? { previousState } : {});

  it('registers the hint button hidden before the first wrong answer', () => {
    const question = createHintQuestion({
      enableHints: true,
      hints: ['Hint one'],
    });
    question.addButton = vi.fn();
    question.updateHintButtonState = vi.fn();

    question.addHintButton();

    expect(question.addButton).toHaveBeenCalledWith(
      'hint',
      expect.any(String),
      expect.any(Function),
      false,
    );
  });

  it('registers a persisted hint button as visible', () => {
    const question = createHintQuestion({
      enableHints: true,
      hints: ['Hint one'],
    }, { hintsUnlocked: true });
    question.addButton = vi.fn();
    question.updateHintButtonState = vi.fn();

    question.addHintButton();

    expect(question.addButton).toHaveBeenCalledWith(
      'hint',
      expect.any(String),
      expect.any(Function),
      true,
    );
  });

  it('keeps hints locked until the first wrong answer', () => {
    const question = createHintQuestion({
      enableHints: true,
      hints: ['Think about the loop bounds.'],
    });
    question.resizeActionHandler = vi.fn();
    question.showButton = vi.fn();

    expect(question.hintCascade.isEnabled()).toBe(true);
    expect(question.hintCascade.isAvailable()).toBe(false);
    expect(question.hintCascade.hasUnrevealedHints()).toBe(false);

    question.hintAction();
    expect(question.hintCascade.getHintsRevealed()).toBe(0);
    expect(question.showButton).not.toHaveBeenCalled();

    question.applyScoreFeedback = vi.fn();
    question.showRetryAfterCheck = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.evaluate();

    expect(question.hintCascade.isUnlocked()).toBe(true);
    expect(question.hintCascade.isAvailable()).toBe(true);
    expect(question.showButton).toHaveBeenCalledWith('hint');
  });

  it('reveals authored hints one by one and reports usage via xAPI', () => {
    const question = createHintQuestion({
      enableHints: true,
      hints: ['Think about the loop bounds.', 'Use len(numbers).'],
    }, { hintsUnlocked: true });
    question.resizeActionHandler = vi.fn();

    expect(question.hintCascade.isEnabled()).toBe(true);
    expect(question.hintCascade.hasUnrevealedHints()).toBe(true);

    question.hintAction();
    expect(question.hintCascade.getHintsRevealed()).toBe(1);

    question.hintAction();
    question.hintAction();
    expect(question.hintCascade.getHintsRevealed()).toBe(2);

    expect(question.getState()).toEqual({ hintsUnlocked: true, hintsRevealed: 2 });
    expect(question.buildResultStatement().extensions).toEqual({
      'https://opencoding.de/xapi/extension/hints-revealed': 2,
      'https://opencoding.de/xapi/extension/hints-unlocked': true,
      'https://opencoding.de/xapi/extension/hints-total': 2,
    });
  });

  it('restores the revealed hint count across reloads', () => {
    const question = createHintQuestion({
      enableHints: true,
      hints: ['Hint one', 'Hint two'],
    }, { hintsRevealed: 1, hintsUnlocked: true });

    expect(question.hintCascade.getHintsRevealed()).toBe(1);
    expect(question.hintCascade.hasUnrevealedHints()).toBe(true);
  });

  it('unlocks hints for partially correct submissions with partial credit', () => {
    const results = {
      getScore: () => 1,
      getMaxScore: () => 2,
      getRelativeScore: () => 0.5,
    };
    mocks.createTester.mockReturnValue({
      getScore: () => 0,
      results,
      view: { getDOM: () => document.createElement('div') },
    });

    const question = new CodeQuestion({
      gradingSettings: { gradingMethod: 'ioTestCases', partialCredit: true },
      hintSettings: { enableHints: true, hints: ['Hint one'] },
    }, 1);
    question.applyScoreFeedback = vi.fn();
    question.showRetryAfterCheck = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showButton = vi.fn();

    expect(question.success()).toBe(true);
    expect(question.isTaskSolved()).toBe(false);

    question.evaluate();

    expect(question.hintCascade.isAvailable()).toBe(true);
    expect(question.failedChecks).toBe(1);
  });

  it('does not unlock hints after a fully correct partial-credit submission', () => {
    const results = {
      getScore: () => 2,
      getMaxScore: () => 2,
      getRelativeScore: () => 1,
    };
    mocks.createTester.mockReturnValue({
      getScore: () => 1,
      results,
      view: { getDOM: () => document.createElement('div') },
    });

    const question = new CodeQuestion({
      gradingSettings: { gradingMethod: 'ioTestCases', partialCredit: true },
      hintSettings: { enableHints: true, hints: ['Hint one'] },
    }, 1);
    question.applyScoreFeedback = vi.fn();
    question.showRetryAfterCheck = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showButton = vi.fn();

    question.evaluate();

    expect(question.hintCascade.isAvailable()).toBe(false);
    expect(question.failedChecks).toBe(0);
  });

  it('synchronizes the hint button state after H5P attaches it', () => {
    vi.useFakeTimers();

    try {
      const question = createHintQuestion({
        enableHints: true,
        hints: ['Hint one'],
      });
      question.showButton = vi.fn();
      question.updateHintButtonState = vi.fn();

      question.unlockHintsAfterWrongAnswer();
      expect(question.showButton).toHaveBeenCalledWith('hint');
      expect(question.updateHintButtonState).not.toHaveBeenCalled();

      vi.runAllTimers();

      expect(question.updateHintButtonState).toHaveBeenCalledTimes(1);
    }
    finally {
      vi.useRealTimers();
    }
  });

  it('renders hints as markdown and announces them via a live region', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(text) {
        this.text = text;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.innerHTML = `<strong>${this.text}</strong>`;
        return div;
      }
    };

    try {
      const question = createHintQuestion({
        enableHints: true,
        hints: ['Hint one'],
      }, { hintsUnlocked: true });
      question.resizeActionHandler = vi.fn();
      question.appendResolvedMarkdown = (container, markdown) => {
        container.append(markdown.getMarkdownDiv());
      };

      question.hintAction();

      const panel = question.hintCascade.panelElement;
      expect(panel.getAttribute('aria-live')).toBe('polite');
      expect(panel.querySelector('.codequestion-hints__item strong')?.textContent)
        .toBe('Hint one');
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('treats persisted failed checks from older states as unlocked', () => {
    const question = createHintQuestion({
      enableHints: true,
      hints: ['Hint one'],
    }, { failedChecks: 1 });

    expect(question.hintCascade.isUnlocked()).toBe(true);
    expect(question.hintCascade.isAvailable()).toBe(true);
  });

  it('unlocks hints for answer-form tasks after a wrong selection', () => {
    const question = new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'multipleChoice',
        multipleChoice: {
          choices: [{ text: 'Wrong', correct: false }, { text: 'Right', correct: true }],
        },
      },
      hintSettings: { enableHints: true, hints: ['Hint one'] },
    }, 1);
    question.showButton = vi.fn();
    question.applyScoreFeedback = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.showRetryAfterCheck = vi.fn();
    question.multipleChoiceMode.selectedChoices = new Set(['0']);

    question.evaluate();

    expect(question.hintCascade.isAvailable()).toBe(true);
    expect(question.failedChecks).toBe(0);
    expect(question.showButton).toHaveBeenCalledWith('hint');
  });

  it('stays inactive without authored hints', () => {
    const question = createHintQuestion({});

    expect(question.hintCascade.isEnabled()).toBe(false);
    expect(question.buildResultStatement().extensions).toBeUndefined();
  });

  it('stays inactive when hints are authored but the toggle is off', () => {
    const question = createHintQuestion({
      enableHints: false,
      hints: ['Hint one'],
    });

    expect(question.hintCascade.isEnabled()).toBe(false);
    expect(question.hintCascade.hasUnrevealedHints()).toBe(false);
    expect(question.buildResultStatement().extensions).toBeUndefined();
  });
});

describe('Worked example', () => {
  const createWorkedExampleQuestion = (workedExampleSettings, previousState = undefined) => new CodeQuestion({
    contentType: 'text_only',
    gradingSettings: { gradingMethod: 'ioTestCases' },
    workedExampleSettings,
  }, 1, previousState ? { previousState } : {});

  it('reveals the worked example after the configured number of failed checks', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = createWorkedExampleQuestion({
      enable: true,
      revealAfterFailedChecks: 2,
      code: 'total = sum(numbers)',
    });
    question.applyScoreFeedback = vi.fn();
    question.showRetryAfterCheck = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();
    question.resizeActionHandler = vi.fn();
    question.setCodeContainer = vi.fn();

    try {
      question.evaluate();
      expect(question.workedExampleRevealed).toBe(false);

      question.evaluate();
      expect(question.workedExampleRevealed).toBe(true);
      expect(question.parentDiv.querySelector('.codequestion-worked-example')).not.toBeNull();
      expect(question.getState()).toMatchObject({
        failedChecks: 2,
        workedExampleRevealed: true,
      });
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('keeps a revealed worked example visible across reloads', () => {
    const originalMarkdown = H5P.Markdown;
    H5P.Markdown = class MarkdownMock {
      constructor(markdown) {
        this.markdown = markdown;
      }

      getMarkdownDiv() {
        const div = document.createElement('div');
        div.textContent = this.markdown;
        return div;
      }
    };

    const question = createWorkedExampleQuestion({
      enable: true,
      code: 'total = sum(numbers)',
    }, { workedExampleRevealed: true, failedChecks: 3 });
    question.setContent = vi.fn();
    question.addButton = vi.fn();

    try {
      question.registerDomElements();

      expect(question.parentDiv.querySelector('.codequestion-worked-example')).not.toBeNull();
    }
    finally {
      H5P.Markdown = originalMarkdown;
    }
  });

  it('does not count failed checks for sort, MC or Parsons tasks', () => {
    const question = new CodeQuestion({
      gradingSettings: {
        gradingMethod: 'sortItems',
        sortItems: { items: [{ text: 'A' }, { text: 'B' }] },
      },
      workedExampleSettings: { enable: true, code: 'x = 1' },
    }, 1);
    question.applyScoreFeedback = vi.fn();
    question.showRetryAfterCheck = vi.fn();
    question.sendCompletedEvent = vi.fn();
    question.scheduleEvaluationFrameSync = vi.fn();

    question.evaluate();
    question.evaluate();

    expect(question.failedChecks).toBe(0);
    expect(question.workedExampleRevealed).toBe(false);
  });
  it('uses weighted integer points only when partial credit is explicitly enabled', () => {
    const results = { getScore: () => 3, getMaxScore: () => 5 };
    mocks.createTester.mockReturnValue({ results, getScore: () => 0, view: {} });
    const partial = new CodeQuestion({ gradingSettings: { gradingMethod: 'functionTests', partialCredit: true } }, 1);
    expect(partial.getScore()).toBe(3);
    expect(partial.getMaxScore()).toBe(5);
    const legacy = new CodeQuestion({ gradingSettings: { gradingMethod: 'functionTests' } }, 1);
    expect(legacy.getScore()).toBe(0);
    expect(legacy.getMaxScore()).toBe(2);
  });

  describe('matching grading', () => {
    beforeEach(() => {
      mocks.createTester.mockReset();
    });

    const createMatching = (extras) => new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: {
        gradingMethod: 'matching',
        matching: {
          pairs: [
            { left: '`liste[0]`', right: 'O(1)' },
            { left: 'eine Schleife', right: 'O(n)' },
            { left: 'zwei Schleifen ineinander', right: 'O(n²)' },
            { left: 'ein weiterer Zugriff', right: 'O(1)' },
          ],
          distractors: ['O(2ⁿ)'],
        },
      },
    }, 1, extras);

    it('is graded without a code tester and needs every pair', () => {
      const question = createMatching();

      expect(mocks.createTester).not.toHaveBeenCalled();
      expect(question.isMatchingQuestion()).toBe(true);
      expect(question.isAnswerFormQuestion()).toBe(true);
      expect(question.codeTester).toBeNull();
      expect(question.hasCheckButton).toBe(true);
      expect(question.hasRunButton).toBe(false);
      expect(question.getMaxScore()).toBe(1);
      expect(question.getScore()).toBe(0);

      question.matchingMode.handleChange('pair_0', 'O(1)');
      question.matchingMode.handleChange('pair_1', 'O(n)');
      question.matchingMode.handleChange('pair_2', 'O(2ⁿ)');
      question.matchingMode.handleChange('pair_3', 'O(1)');
      expect(question.matchingMode.countCorrect()).toBe(3);
      expect(question.getScore()).toBe(0);

      question.matchingMode.handleChange('pair_2', 'O(n²)');
      expect(question.getScore()).toBe(1);
      expect(question.success()).toBe(true);
    });

    it('offers each right entry once, including distractors, and keeps ties apart', () => {
      const question = createMatching();

      expect([...question.matchingMode.rightOrder].sort()).toEqual(['O(1)', 'O(2ⁿ)', 'O(n)', 'O(n²)']);
    });

    it('persists answers and ignores stale ones', () => {
      const question = createMatching({
        previousState: { matchingAnswers: { pair_0: 'O(1)', pair_1: 'gone', unknown: 'O(n)' } },
      });

      expect(question.matchingMode.answers).toEqual({ pair_0: 'O(1)' });
      expect(question.answerGiven).toBe(true);
      expect(question.getState().matchingAnswers).toEqual({ pair_0: 'O(1)' });
    });

    it('renders one drop-down per pair, restores the choice and resets', () => {
      const question = createMatching({ previousState: { matchingAnswers: { pair_1: 'O(n)' } } });
      question.getMarkdownOptions = () => ({});
      question.appendResolvedMarkdown = (target, markdown) => { target.textContent = markdown.text || ''; };
      globalThis.H5P.Markdown = class { constructor(text) { this.text = text; } };
      const fieldset = question.matchingMode.render();

      const selects = fieldset.querySelectorAll('select');
      expect(selects).toHaveLength(4);
      expect(selects[1].value).toBe('O(n)');
      expect(selects[0].querySelectorAll('option')).toHaveLength(5);

      selects[0].value = 'O(1)';
      selects[0].dispatchEvent(new Event('change'));
      expect(question.matchingMode.answers.pair_0).toBe('O(1)');

      question.matchingMode.applyFeedback();
      expect(fieldset.querySelector('.codequestion-matching__count').hidden).toBe(false);
      question.matchingMode.reset();
      expect(question.matchingMode.answers).toEqual({});
      expect(selects[0].value).toBe('');
    });

    it('reports xAPI matching data', () => {
      const question = createMatching();

      expect(question.xapiReporter.getxAPIInteractionType()).toBe('matching');
      expect(question.xapiReporter.getCorrectResponsesPattern()[0]).toContain('pair_2->O(n²)');
    });
  });

  describe('short answer grading', () => {
    beforeEach(() => {
      mocks.createTester.mockReset();
    });

    const createShort = (shortAnswer, extras) => new CodeQuestion({
      contentType: 'text_only',
      gradingSettings: { gradingMethod: 'shortAnswer', shortAnswer },
    }, 1, extras);

    it('accepts numbers with a decimal comma and the configured tolerance', () => {
      const question = createShort({ answers: ['999'], tolerance: 0.5 });
      const mode = question.shortAnswerMode;

      expect(mocks.createTester).not.toHaveBeenCalled();
      expect(question.isShortAnswerQuestion()).toBe(true);
      expect(mode.isCorrect('999')).toBe(true);
      expect(mode.isCorrect(' 999,4 ')).toBe(true);
      expect(mode.isCorrect('1 000')).toBe(false);
      expect(mode.isCorrect('neunhundert')).toBe(false);
      expect(mode.isCorrect('')).toBe(false);
    });

    it('accepts the configured unit typed behind the value', () => {
      const mode = createShort({ answers: ['999'], unit: 'Vergleiche' }).shortAnswerMode;

      expect(mode.isCorrect('999 Vergleiche')).toBe(true);
      expect(mode.isCorrect('999vergleiche')).toBe(true);
      expect(mode.isCorrect('998 Vergleiche')).toBe(false);
    });

    it('compares text without case, spaces and superscript notation', () => {
      const question = createShort({ answers: ['O(n²)'] });
      const mode = question.shortAnswerMode;

      ['O(n²)', 'o(n^2)', ' O ( n ^ 2 ) '].forEach((text) => expect(mode.isCorrect(text)).toBe(true));
      expect(mode.isCorrect('O(n)')).toBe(false);
      expect(createShort({ answers: ['A'], ignoreCase: false }).shortAnswerMode.isCorrect('a')).toBe(false);
    });

    it('scores, persists and reports through xAPI', () => {
      const question = createShort({ answers: ['3', 'drei'] }, { previousState: { shortAnswer: 'Drei' } });

      expect(question.answerGiven).toBe(true);
      expect(question.getState().shortAnswer).toBe('Drei');
      expect(question.getScore()).toBe(1);
      question.shortAnswerMode.value = '4';
      expect(question.getScore()).toBe(0);
      expect(question.xapiReporter.getxAPIInteractionType()).toBe('fill-in');
      expect(question.xapiReporter.getCorrectResponsesPattern()).toEqual(['3', 'drei']);
    });

    it('submits with Enter and clears on reset', () => {
      const question = createShort({ answers: ['3'], unit: 'Schritte' });
      question.checkAction = vi.fn();
      const fieldset = question.shortAnswerMode.render();
      const input = fieldset.querySelector('input');

      input.value = '3';
      input.dispatchEvent(new Event('input'));
      expect(question.answerGiven).toBe(true);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(question.checkAction).toHaveBeenCalled();
      expect(fieldset.textContent).toContain('Schritte');

      question.shortAnswerMode.applyFeedback();
      expect(fieldset.classList.contains('is-correct')).toBe(true);
      question.shortAnswerMode.reset();
      expect(input.value).toBe('');
      expect(fieldset.classList.contains('is-correct')).toBe(false);
    });
  });

});
