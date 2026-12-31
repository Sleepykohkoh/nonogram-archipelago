import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useSteamController } from './useSteamController';

// Standard Gamepad API button indices (Xbox layout; Switch swaps A/B).
export const GAMEPAD_BUTTON = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  VIEW: 8,
  MENU: 9,
  R3: 11,
  DPAD_UP: 12,
  DPAD_DOWN: 13,
  DPAD_LEFT: 14,
  DPAD_RIGHT: 15,
} as const;

export type PuzzleInput = {
  switchLayout: boolean;
  anyPressed?: boolean;
  dr: number;
  dc: number;
  pressed: (index: number) => boolean;
  held: (index: number) => boolean;
};

// Standard Gamepad API layout. Sample button states rather than retaining the
// browser's Gamepad object, which may be updated in place between frames.
export function useGamepad(enabled: () => boolean, handle: (input: PuzzleInput) => void, reset: () => void) {
  const connected = ref(false);
  const steam = useSteamController();
  const status = ref('');
  let ignored: boolean[] = [];
  let native = typeof navigator.getGamepads === 'function';
  let frame = 0;
  let previous: boolean[] = [];
  let direction = 0;
  let repeatAt = 0;
  let ready = false;
  let index = -1;

  function poll(now: number) {
    frame = requestAnimationFrame(poll);
    const direct = steam.current();
    let browserPad: Gamepad | undefined;
    if (native && !direct) {
      try {
        const pads = Array.from(navigator.getGamepads()).filter((p): p is Gamepad => !!p?.connected);
        browserPad = pads.find(p => p.buttons.some(b => b.pressed)) ??
          pads.find(p => p.index === index) ?? pads.find(p => p.mapping === 'standard') ?? pads[0];
      } catch { native = false; }
    }
    const pad = direct ?? browserPad;
    connected.value = !!pad;
    const editing = document.activeElement?.matches(
      'input:not([type="checkbox"], [type="range"], [type="color"], [type="button"], [type="submit"], [type="reset"]), textarea, select, [contenteditable]',
    );
    status.value = !document.hasFocus() ? 'Click the game to focus it.' :
      editing ? 'Leave the text field to resume input.' :
      direct ? 'Steam Controller · Direct input active' :
      browserPad ? browserPad.id + (browserPad.mapping ? '' : ' · Basic mapping') :
      steam.listening.value ? 'Waiting for controller data. Wake the controller or reconnect the receiver.' :
      native ? 'No gamepad detected. Press a button and release it.' : 'Browser gamepad access unavailable.';
    if (!pad || !document.hasFocus() || !enabled() || editing) {
      if (ready) pause();
      return;
    }

    const buttons = pad.buttons.map(b => b.pressed);
    // Right stick left/right also scrubs editable mark history.
    if (pad.mapping === 'standard') {
      buttons[GAMEPAD_BUTTON.LT] ||= (pad.axes[2] ?? 0) < -0.65;
      buttons[GAMEPAD_BUTTON.RT] ||= (pad.axes[2] ?? 0) > 0.65;
    }
    // Ignore only buttons already down on focus. A stuck button must not block the rest.
    if (ready && index !== pad.index) pause();
    if (!ready) ignored = buttons.slice();
    buttons.forEach((down, i) => {
      if (!down) ignored[i] = false;
      if (ignored[i]) buttons[i] = false;
    });
    const held = (i: number) => !!buttons[i];
    const pressed = (i: number) => held(i) && !previous[i];
    let dc = Number(held(GAMEPAD_BUTTON.DPAD_RIGHT)) - Number(held(GAMEPAD_BUTTON.DPAD_LEFT));
    let dr = Number(held(GAMEPAD_BUTTON.DPAD_DOWN)) - Number(held(GAMEPAD_BUTTON.DPAD_UP));
    if (!dc && !dr) {
      const [x = 0, y = 0] = pad.axes;
      if (Math.abs(x) > 0.55 && Math.abs(x) > Math.abs(y)) dc = Math.sign(x);
      else if (Math.abs(y) > 0.55) dr = Math.sign(y);
    }

    const next = dr * 3 + dc;
    if (!ready) {
      index = pad.index;
      ready = true;
      direction = next;
      repeatAt = now + 300;
    } else {
      const move = next !== 0 && (next !== direction || now >= repeatAt);
      if (move) repeatAt = now + (next === direction ? 95 : 300);
      direction = next;
      if (move || buttons.some((down, i) => down !== previous[i])) {
        handle({ anyPressed: buttons.some((down, i) => down && !previous[i]), switchLayout: /nintendo|switch|joy-con|057e/i.test(pad.id), dr: move ? dr : 0, dc: move ? dc : 0, pressed, held });
      }
    }
    previous = buttons;
  }

  function pause() {
    ready = false;
    reset();
  }
  onMounted(() => {
    window.addEventListener('blur', pause);
    frame = requestAnimationFrame(poll);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('blur', pause);
    cancelAnimationFrame(frame);
  });
  return { connected, status, steam };
}
