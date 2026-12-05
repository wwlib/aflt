'use strict';

const { createWizardController } = require('./controller');
const {
  wizardPickerModel,
  wizardVarsModel,
  wizardStepsModel,
} = require('./view');
const {
  createWizardUiState,
  reduceWizardKey,
  applyStepResult,
  beginResumePrompt,
  statusBarWizard,
  wizardHelpLines,
} = require('./tui-model');
const { listEngines } = require('./models');
const { wizardDetailInnerHeight, wizardDetailInnerWidth, wizardStepsBandRows } = require('./layout');

function attachWizardTui(indexState, handlers = {}) {
  const wizard = createWizardController({
    env: handlers.env || process.env,
    suspendUi: handlers.suspendUi,
    resumeUi: handlers.resumeUi,
    runner: handlers.runner,
  });

  const ui = createWizardUiState();
  let engineMode = null;

  function paintWizard() {
    const w = wizard.state;
    if (w.phase === 'picker') {
      const model = wizardPickerModel(wizard.recipes(), w.pickerIndex);
      return {
        listItems: model.items,
        statusExtra: statusBarWizard('picker', ui),
        wizardPhase: 'picker',
        wizardHelp: wizardHelpLines('picker', ui).join('\n'),
        mode: 'list',
        selectedIndex: w.pickerIndex,
      };
    }
    if (w.phase === 'vars') {
      const v = w.recipe.variables[w.varIndex];
      const fieldError = wizard.varFieldError(v);
      const previewMaxLines = Math.max(10, wizardStepsBandRows(40) - 2);
      const vm = wizardVarsModel(w.recipe, w.values, w.varIndex, {
        modelMode: w.modelMode,
        engineMode,
        modelPickIndex: w.modelPickIndex,
        enginePickIndex: w.enginePickIndex,
        previewValues: wizard.previewValues(),
        fieldError,
        textInput: ui.textInput,
        textInputPurpose: ui.textInputPurpose,
        resumePrompt: ui.resumePrompt,
        previewMaxLines,
        rowWidth: 56,
      });
      return {
        mode: 'wizard-vars',
        wizardVarsMain: vm.varLines.join('\n'),
        wizardVarsPick: vm.pickLines.length ? vm.pickLines.join('\n') : '',
        wizardVarsPickLabel: vm.pickTitle || 'Field',
        wizardVarsPreview: vm.previewLines.join('\n'),
        wizardSubMode: vm.subMode,
        wizardPhase: 'vars',
        wizardHelp: wizardHelpLines('vars', ui, {
          modelMode: w.modelMode === 'pick',
          engineMode: engineMode === 'pick',
        }).join('\n'),
        statusExtra: statusBarWizard('vars', ui),
      };
    }
    const step = w.resolved[w.stepIndex];
    const raw = w.recipe.steps[w.stepIndex];
    const screenRows = 40;
    const screenCols = 120;
    const reviewGate = step && step.kind === 'review-gate';
    const detailInnerHeight = wizardDetailInnerHeight(screenRows, reviewGate);
    const detailInnerWidth = wizardDetailInnerWidth(screenCols, reviewGate);
    const vm = wizardStepsModel(w.resolved, w.machine, w.stepIndex, w.output, {
      rawSteps: w.recipe.steps,
      review: w.review,
      reviewFileIndex: ui.reviewFileIndex,
      showReviewFile: ui.showReviewFile,
      running: w.running,
      outputFollow: w.outputFollow,
      commitPreview: ui.commitConfirmShown ? wizard.commitPreview() : null,
      failurePrompt: ui.failurePrompt,
      detailScrollTop: ui.detailScrollTop,
      detailInnerHeight,
      detailInnerWidth,
      outputInnerWidth: screenCols - 4,
      outputInnerHeight: Math.max(
        8,
        screenRows - 6 - wizardStepsBandRows(screenRows, reviewGate) - 2
      ),
      screenRows,
      reviewGateLayout: reviewGate,
      wizardBandHeight: `${wizardStepsBandRows(screenRows, reviewGate)}`,
    });
    let detailLabel = ' Detail ';
    if (vm.detailOverflowAbove) detailLabel = ' Detail (more ▲) ';
    if (vm.detailOverflowBelow) detailLabel = ' Detail (more ▼) ';
    if (vm.detailOverflowAbove && vm.detailOverflowBelow) {
      detailLabel = ' Detail (more ▲▼) ';
    }
    ui.detailScrollTop = vm.detailScrollTop;
    return {
      listItems: vm.lines,
      detailContent: vm.detail,
      outputContent: vm.output,
      outputMeta: vm.outputMeta,
      wizardStepsWidth: vm.stepsPaneWidth,
      wizardDetailWidth: vm.detailPaneWidth,
      wizardBandHeight: vm.wizardBandHeight,
      wizardDetailLabel: detailLabel,
      detailChecksIndex: vm.detailChecksIndex,
      detailScrollTop: vm.detailScrollTop,
      mode: 'wizard-steps',
      wizardPhase: 'steps',
      wizardHelp: wizardHelpLines('steps', ui, { stepKind: step && step.kind }).join('\n'),
      statusExtra: statusBarWizard('steps', ui, {
        stepKind: step && step.kind,
      }),
      outputFollow: w.outputFollow,
    };
  }

  async function applyEffects(effects) {
    for (const eff of effects) {
      const w = wizard.state;
      switch (eff.type) {
        case 'move': {
          const delta = eff.delta || 0;
          if (w.phase === 'picker') {
            const n = wizard.recipes().length;
            w.pickerIndex = Math.max(0, Math.min(n - 1, w.pickerIndex + delta));
          } else if (w.phase === 'vars') {
            const n = (w.recipe && w.recipe.variables.length) || 0;
            w.varIndex = Math.max(0, Math.min(n - 1, w.varIndex + delta));
            w.modelMode = null;
            engineMode = null;
          } else if (w.phase === 'steps') {
            const n = w.resolved.length;
            w.stepIndex = Math.max(0, Math.min(n - 1, w.stepIndex + delta));
            ui.failurePrompt = false;
            ui.detailScrollTop = 0;
            const raw = w.recipe.steps[w.stepIndex];
            if (raw && raw.kind === 'review-gate') {
              wizard.state.review.awaitingOverride = false;
            }
          }
          break;
        }
        case 'detail-scroll': {
          ui.detailScrollTop = Math.max(0, ui.detailScrollTop + (eff.delta || 0));
          break;
        }
        case 'select-recipe': {
          const recs = wizard.recipes();
          const r = recs[w.pickerIndex];
          if (r && r.valid) {
            wizard.selectRecipe(r.id);
            if (w.resumeOffer && w.resumeOffer.length) {
              beginResumePrompt(ui, w.resumeOffer);
            }
          }
          break;
        }
        case 'resume-steps':
          wizard.resumeFromState(eff.path);
          break;
        case 'fresh-steps':
          wizard.freshSteps();
          break;
        case 'toggle-bool':
          wizard.setVar(eff.name, !w.values[eff.name]);
          break;
        case 'set-var':
          wizard.setVar(eff.name, eff.value);
          break;
        case 'set-model-free': {
          const r = wizard.setModelFreeText(eff.text);
          if (!r.ok) indexState.flash = r.error;
          break;
        }
        case 'model-mode':
          w.modelMode = eff.mode;
          if (eff.mode === 'pick') wizard.syncModelPickIndex();
          break;
        case 'engine-mode':
          engineMode = eff.mode;
          if (eff.mode === 'pick') {
            const engines = listEngines();
            w.enginePickIndex = Math.max(0, engines.indexOf(w.values.engine));
          }
          break;
        case 'model-pick-delta': {
          const eng = w.values.engine || 'copilot';
          const { models } = wizard.modelsForEngine(eng);
          const max = models.length; // +1 for Other row
          w.modelPickIndex = Math.max(
            0,
            Math.min(max, w.modelPickIndex + (eff.delta || 0))
          );
          break;
        }
        case 'model-pick-accept': {
          const eng = w.values.engine || 'copilot';
          const { models } = wizard.modelsForEngine(eng);
          if (w.modelPickIndex >= models.length) {
            ui.textInputPurpose = 'model';
            ui.textInput = String(w.values.model || '');
            w.modelMode = null;
          } else {
            wizard.acceptModelFromList();
            w.modelMode = null;
          }
          break;
        }
        case 'engine-pick-delta': {
          const engines = listEngines();
          w.enginePickIndex = Math.max(
            0,
            Math.min(engines.length - 1, w.enginePickIndex + (eff.delta || 0))
          );
          break;
        }
        case 'engine-pick-accept': {
          const engines = listEngines();
          wizard.setVar('engine', engines[w.enginePickIndex]);
          engineMode = null;
          break;
        }
        case 'start-steps': {
          const res = wizard.validateVars();
          if (!res.ok) {
            indexState.flash = res.errors.join('; ');
            break;
          }
          if (ui.resumePrompt) break;
          wizard.freshSteps();
          break;
        }
        case 'choice-delta':
          wizard.setChoiceIndex(eff.delta);
          break;
        case 'review-focus-delta':
          ui.reviewFileIndex = Math.max(
            0,
            ui.reviewFileIndex + (eff.delta || 0)
          );
          break;
        case 'review-toggle':
          wizard.toggleReviewItem(ui.reviewFileIndex);
          break;
        case 'review-override': {
          const r = wizard.confirmReviewOverride();
          if (!r.ok) indexState.flash = r.error;
          else ui.failurePrompt = false;
          break;
        }
        case 'toggle-follow':
          w.outputFollow = !w.outputFollow;
          break;
        case 'set-edited-command':
          wizard.setEditedCommand(eff.text);
          break;
        case 'cancel-child':
          wizard.cancelRun();
          w.running = false;
          break;
        case 'skip-step':
          wizard.skipStep();
          ui.failurePrompt = false;
          break;
        case 'retry-step':
          wizard.retryStep();
          ui.failurePrompt = false;
          break;
        case 'abort-wizard':
          wizard.abort();
          engineMode = null;
          Object.assign(ui, createWizardUiState());
          break;
        case 'run-step': {
          const result = await wizard.executeCurrentStep({
            commitConfirmed: Boolean(eff.commitConfirmed),
          });
          applyStepResult(ui, result);
          if (result.needCommitConfirm) {
            /* applyStepResult sets commitConfirmShown */
          } else if (!result.ok && result.error) {
            if (!result.needReviewOverride) indexState.flash = result.error;
          }
          const stepNow = w.resolved[w.stepIndex];
          const rawNow = w.recipe.steps[w.stepIndex];
          if (rawNow && rawNow.kind === 'review-gate') {
            /* keep checklist */
          }
          if (handlers.schedulePaint) handlers.schedulePaint();
          break;
        }
        default:
          break;
      }
    }
  }

  function handleWizardKey(key) {
    const w = wizard.state;
    const step = w.resolved && w.resolved[w.stepIndex];
    const raw = w.recipe && w.recipe.steps && w.recipe.steps[w.stepIndex];
    let commandPreview = '';
    if (step && step.commands && step.commands[0]) {
      commandPreview = step.commands[0].shell;
    }
    const st = step && w.machine && w.machine.steps[step.id];
    const gatePending =
      step &&
      step.kind === 'review-gate' &&
      st &&
      st.status !== 'done' &&
      st.status !== 'skipped';
    const ctx = {
      currentVar: w.recipe && w.recipe.variables[w.varIndex],
      values: w.values,
      modelMode: w.modelMode,
      engineMode,
      resolvedStep: step,
      rawStep: raw,
      running: w.running,
      reviewAwaitingOverride: w.review && w.review.awaitingOverride,
      gatePending,
      commandPreview,
    };
    const effects = reduceWizardKey(ui, w.phase, key, ctx);
    return applyEffects(effects);
  }

  function handleWizardAction(name, data) {
    if (name === 'wizard-key' && data && data.key != null) {
      return handleWizardKey(data.key);
    }
    if (name === 'wizard-quit') {
      wizard.abort();
      Object.assign(ui, createWizardUiState());
      engineMode = null;
      return true;
    }
    return false;
  }

  return { wizard, ui, paintWizard, handleWizardAction, handleWizardKey };
}

module.exports = {
  attachWizardTui,
};