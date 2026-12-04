'use strict';

const VIEW_ORDER = ['fleet', 'loops', 'alerts', 'wizard'];

/**
 * Map neo-blessed keypress to a canonical token (no blessed dependency).
 */
function normalizeKey(ch, key) {
  const k = key && typeof key === 'object' ? key : {};
  if (k.ctrl && (k.name === 'c' || ch === '\x03')) return 'C-c';
  // neo-blessed emits TWO keypress events for a physical Enter (name 'return' then a synthetic
  // name 'enter'); only the synthetic 'enter' counts, otherwise Enter would fire twice.
  if (k.name === 'return') return null;
  if (k.name === 'enter') return 'enter';
  if (k.name === 'escape') return 'escape';
  if (k.name === 'backspace' || ch === '\x7f' || ch === '\b') return 'backspace';
  if (k.name === 'tab' || ch === '\t') return 'tab';
  if (k.name === 'up') return 'up';
  if (k.name === 'down') return 'down';
  if (k.name === 'left') return 'left';
  if (k.name === 'right') return 'right';
  if (k.name === 'pageup') return 'pageup';
  if (k.name === 'pagedown') return 'pagedown';
  if (k.name === 'space') return ' ';
  if (k.name === 'f1') return 'f1';
  if (k.name === 'question' || ch === '?') return '?';
  if (k.name === 'slash') return '/';

  if (k.name && k.name.length === 1 && /^[a-z0-9]$/i.test(k.name)) {
    if (k.shift && ch && ch.length === 1) return ch;
    if (k.shift) return String(k.name).toUpperCase();
    return k.name;
  }

  if (ch && ch.length === 1 && !k.ctrl && !k.meta && ch >= ' ' && ch !== '\x7f') {
    return ch;
  }

  return null;
}

function createKeyDispatcher({ getContext, emit }) {
  function dispatch(ch, key) {
    const ctx = getContext() || {};
    const canon = normalizeKey(ch, key);
    if (canon == null) return;

    if (canon === 'C-c') {
      emit('quit', { sig: 'SIGINT' });
      return;
    }

    if (ctx.helpOpen) {
      if (canon === '?' || canon === 'f1') {
        emit('toggle-help', {});
      } else if (canon === 'escape' || canon === 'q' || canon === '?') {
        emit('close-help', {});
      }
      return;
    }

    if ((canon === '?' && !ctx.textCapture) || canon === 'f1') {
      emit('toggle-help', {});
      return;
    }

    if (ctx.textCapture) {
      if (canon === 'enter') {
        emit('wizard-key', { key: 'enter' });
      } else if (canon === 'escape') {
        emit('wizard-key', { key: 'escape' });
      } else if (canon === 'backspace') {
        emit('wizard-key', { key: 'backspace' });
      } else if (canon.length === 1) {
        emit('wizard-char', { ch: canon });
      }
      return;
    }

    if (ctx.view === 'wizard') {
      if (canon === 'tab') {
        emit('view-cycle', {});
        return;
      }
      if (canon === '1') {
        emit('view', { view: 'fleet' });
        return;
      }
      if (canon === '2') {
        emit('view', { view: 'loops' });
        return;
      }
      if (canon === '3') {
        emit('view', { view: 'alerts' });
        return;
      }
      if (canon === '4' || canon === 'w') {
        emit('view', { view: 'wizard' });
        return;
      }
      if (canon === 'q') {
        emit('quit', {});
        return;
      }
      if (canon === 'escape') {
        emit('wizard-key', { key: 'escape' });
        return;
      }
      if (canon === 'backspace') {
        emit('wizard-key', { key: 'escape' });
        return;
      }
      if (canon === 'f') {
        emit('wizard-key', { key: 'f' });
        return;
      }
      emit('wizard-key', { key: canon });
      return;
    }

    if (ctx.pendingConfirm) {
      if (canon === 'y' || canon === 'Y') {
        emit('confirm', { yes: true });
        return;
      }
      if (canon === 'n' || canon === 'N') {
        emit('confirm', { yes: false });
        return;
      }
      if (canon === 'escape' || canon === 'backspace') {
        emit('back', {});
        return;
      }
    }

    if (canon === 'tab') {
      emit('view-cycle', {});
      return;
    }
    if (canon === '1') {
      emit('view', { view: 'fleet' });
      return;
    }
    if (canon === '2') {
      emit('view', { view: 'loops' });
      return;
    }
    if (canon === '3') {
      emit('view', { view: 'alerts' });
      return;
    }
    if (canon === '4' || canon === 'w') {
      emit('view', { view: 'wizard' });
      return;
    }
    if (canon === 'q') {
      emit('quit', {});
      return;
    }
    if (canon === 'escape' || canon === 'backspace') {
      emit('back', {});
      return;
    }
    if (canon === 'j' || canon === 'down') {
      emit('move', { delta: 1 });
      return;
    }
    if (canon === 'k' || canon === 'up') {
      emit('move', { delta: -1 });
      return;
    }
    if (canon === 'enter') {
      emit('enter', {});
      return;
    }
    if (canon === 'f') {
      emit('toggle-follow', {});
      return;
    }
    if (canon === 'a') {
      emit('ack-alert', {});
      return;
    }
    if (canon === 'A') {
      emit('clear-alerts', {});
      return;
    }
    if (canon === 'b') {
      emit('toggle-pref', { key: 'bell' });
      return;
    }
    if (canon === 'h') {
      emit('toggle-pref', { key: 'highlightAlerts' });
      return;
    }
    if (canon === 'H') {
      emit('toggle-pref', { key: 'showAlertCount' });
      return;
    }
    if (canon === 'o') {
      emit('open-herdr', {});
      return;
    }
    if (canon === 'n') {
      emit('new-run', {});
      return;
    }
    if (canon === 'm') {
      emit('send', {});
      return;
    }
    if (canon === 'r') {
      emit('resume', {});
      return;
    }
    if (canon === 'x') {
      emit('stop', {});
      return;
    }
    if (canon === 'y' || canon === 'Y') {
      emit('confirm', { yes: true });
      return;
    }
    if (canon === 'R') {
      emit('refresh', {});
      return;
    }
  }

  return { dispatch, normalizeKey };
}

module.exports = {
  normalizeKey,
  createKeyDispatcher,
  VIEW_ORDER,
};