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
) {
  const keys = new Set<string>();
  let counting = false;

  function send(button: number | undefined, dr = 0, dc = 0) {
    handle({
      dr, dc, switchLayout: false,
      pressed: i => i === button,
      held: i => (i === GAMEPAD_BUTTON.RB && counting) || [...keys].some(k => actions[k] === i),
    });
  }

  function blocked() {
    return (
      !enabled() ||
      document.activeElement?.matches(
        'input:not([type="checkbox"], [type="range"], [type="color"], [type="button"], [type="submit"], [type="reset"]), textarea, select, [contenteditable]',
      )
    );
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
    if (key === 'KeyE') counting = true;
    send(action === GAMEPAD_BUTTON.LT && e.shiftKey ? GAMEPAD_BUTTON.RT : action, move?.[0], move?.[1]);
  }

  function up(e: KeyboardEvent) {
    if (!keys.delete(e.code)) return;
    if (counting && !keys.has('KeyE')) {
      counting = false;
      clear();
    }
  }

  function reset() {
    keys.clear();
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

  return { mouseCount: () => counting, reset };
}
