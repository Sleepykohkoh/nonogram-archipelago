import { onBeforeUnmount, onMounted } from 'vue';
import { GAMEPAD_BUTTON, type PuzzleInput } from './useGamepad';

// Reuse the standard gamepad actions so both input methods obey the same puzzle rules.
const actions: Record<string, number> = {
  Enter: GAMEPAD_BUTTON.A,
  NumpadEnter: GAMEPAD_BUTTON.A,
  KeyC: GAMEPAD_BUTTON.A,
  KeyF: GAMEPAD_BUTTON.B,
  BracketRight: GAMEPAD_BUTTON.B,
  KeyR: GAMEPAD_BUTTON.Y,
  BracketLeft: GAMEPAD_BUTTON.Y,
  KeyQ: GAMEPAD_BUTTON.LB,
  KeyE: GAMEPAD_BUTTON.RB,
  Digit1: GAMEPAD_BUTTON.LT,
  Numpad1: GAMEPAD_BUTTON.LT,
  Escape: GAMEPAD_BUTTON.MENU,
  F1: GAMEPAD_BUTTON.R3,
};
const moves: Record<string, [number, number]> = {
  ArrowUp: [-1, 0], KeyW: [-1, 0], ArrowDown: [1, 0], KeyS: [1, 0],
  ArrowLeft: [0, -1], KeyA: [0, -1], ArrowRight: [0, 1], KeyD: [0, 1],
};

export function usePuzzleKeyboard(
  enabled: () => boolean,
  handle: (input: PuzzleInput) => void,
  clear: () => void,
  overGrid: () => boolean,
) {
  const keys = new Set<string>();
  let counting = false;
  let pendingFill = false;
  let holdTimer: number | undefined;

  function cancelFill() {
    pendingFill = false;
    window.clearTimeout(holdTimer);
  }

  function send(button: number | undefined, dr = 0, dc = 0) {
    handle({
      dr, dc, switchLayout: false,
      pressed: i => i === button,
      held: i => (i === GAMEPAD_BUTTON.RB && counting) || [...keys].some(k =>
        actions[k] === i && !(k === 'KeyC' && counting && !keys.has('KeyE'))),
    });
  }

  function blocked() {
    return !enabled() || document.activeElement?.matches('input, textarea, select, [contenteditable]');
  }

  function down(e: KeyboardEvent) {
    const key = e.code;
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || blocked()) return;
    if (e.key === 'Enter' && document.activeElement?.matches('button, a')) return;
    const move = moves[key];
    const action = actions[key];
    if (!move && action == null) return;
    e.preventDefault();
    if (e.repeat && (!move || !keys.has(key))) return;
    keys.add(key);
    // C is both Fill and the mouse ruler. Wait for release or movement to decide.
    if (key === 'KeyC' && !keys.has('KeyE')) {
      pendingFill = !counting;
      if (pendingFill && overGrid()) {
        holdTimer = window.setTimeout(() => {
          if (pendingFill && overGrid() && !blocked() && mouseCount()) send(GAMEPAD_BUTTON.RB);
        }, 220);
      }
      return;
    }
    if (pendingFill && move) send(GAMEPAD_BUTTON.A);
    cancelFill();
    if (key === 'KeyE') counting = true;
    send(action === GAMEPAD_BUTTON.LT && e.shiftKey ? GAMEPAD_BUTTON.RT : action, move?.[0], move?.[1]);
  }

  function up(e: KeyboardEvent) {
    if (!keys.delete(e.code)) return;
    if (e.code === 'KeyC') {
      if (pendingFill && !blocked() && !e.ctrlKey && !e.metaKey && !e.altKey) send(GAMEPAD_BUTTON.A);
      cancelFill();
    }
    if (counting && !keys.has('KeyC') && !keys.has('KeyE')) {
      counting = false;
      clear();
    }
  }

  function mouseCount() {
    if (!keys.has('KeyC') || keys.has('KeyE')) return counting;
    cancelFill();
    counting = true;
    return true;
  }

  function reset() {
    keys.clear();
    cancelFill();
    if (counting) clear();
    counting = false;
  }
  onMounted(() => {
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    window.addEventListener('focusin', reset);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', reset);
    window.removeEventListener('focusin', reset);
  });
  return { mouseCount, reset };
}
