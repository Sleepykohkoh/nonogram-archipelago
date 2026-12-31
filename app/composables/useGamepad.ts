import { onMounted, onBeforeUnmount, ref } from 'vue';

export type PuzzleInput = {
  switchLayout: boolean;
  dr: number;
  dc: number;
  pressed: (index: number) => boolean;
  held: (index: number) => boolean;
};

// Standard Gamepad API layout. Sample button states rather than retaining the
// browser's Gamepad object, which may be updated in place between frames.
export function useGamepad(enabled: () => boolean, handle: (input: PuzzleInput) => void, reset: () => void) {
  const connected = ref(false);
  let frame = 0;
  let previous: boolean[] = [];
  let direction = 0;
  let repeatAt = 0;
  let ready = false;
  let index = -1;

  function poll(now: number) {
    frame = requestAnimationFrame(poll);
    const pad = Array.from(navigator.getGamepads()).find(p => p?.connected && p.mapping === 'standard');
    connected.value = !!pad;
    if (!pad || !document.hasFocus() || !enabled() ||
        document.activeElement?.matches('input, textarea, select, [contenteditable]')) {
      if (ready) pause();
      return;
    }

    const buttons = pad.buttons.map(b => b.pressed);
    // Right stick left/right also scrubs the editable move history.
    buttons[6] ||= (pad.axes[2] ?? 0) < -0.65;
    buttons[7] ||= (pad.axes[2] ?? 0) > 0.65;
    const held = (i: number) => !!buttons[i];
    const pressed = (i: number) => held(i) && !previous[i];
    let dc = Number(held(15)) - Number(held(14));
    let dr = Number(held(13)) - Number(held(12));
    if (!dc && !dr) {
      const [x = 0, y = 0] = pad.axes;
      if (Math.abs(x) > 0.55 && Math.abs(x) > Math.abs(y)) dc = Math.sign(x);
      else if (Math.abs(y) > 0.55) dr = Math.sign(y);
    }

    // Require neutral after connecting or typing so a held button can't edit a cell.
    const next = dr * 3 + dc;
    if (ready && index !== pad.index) pause();
    if (!ready) {
      index = pad.index;
      ready = !next && !buttons.some(Boolean);
      direction = 0;
    } else {
      const move = next !== 0 && (next !== direction || now >= repeatAt);
      if (move) repeatAt = now + (next === direction ? 95 : 300);
      direction = next;
      if (move || buttons.some((down, i) => down !== previous[i])) {
        handle({ switchLayout: /nintendo|switch|joy-con|057e/i.test(pad.id), dr: move ? dr : 0, dc: move ? dc : 0, pressed, held });
      }
    }
    previous = buttons;
  }

  function pause() {
    ready = false;
    reset();
  }
  onMounted(() => {
    if (!navigator.getGamepads) return;
    try { navigator.getGamepads(); } catch { return; } // Blocked by browser permissions.
    window.addEventListener('blur', pause);
    frame = requestAnimationFrame(poll);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('blur', pause);
    cancelAnimationFrame(frame);
  });
  return connected;
}
