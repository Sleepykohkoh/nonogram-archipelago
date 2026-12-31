import { computed } from 'vue';
import { usePersistentRef } from './usePersistence';
import { useTheme } from './useTheme';

const midnight = {
  empty: '#101722', fill: '#d8eaff', grid: '#52647d', guide: '#42caff', cursor: '#ffb533',
  cross: '#ffb79a', auto: '#a5b6cc', clue: '#f3f6ff', complete: '#73dab2', navigation: '#60d9ff',
  mark: '#f5b7ff', mistake: '#ff6579',
};
type Palette = typeof midnight & { count?: string };

export const boardPresets: Record<string, Palette> = {
  Midnight: midnight,
  Contrast: {
    empty: '#000000', fill: '#ffed48', grid: '#737373', guide: '#54baff', cursor: '#ff66e0',
    cross: '#60ffff', auto: '#ffffff', clue: '#fff252', complete: '#63ffc2', navigation: '#70cdff',
    mark: '#ffbcfc', mistake: '#ff5959',
  },
  Ocean: {
    ...midnight, empty: '#071b2a', fill: '#50e3cd', grid: '#48718a', guide: '#b892ff',
    cursor: '#ffca72', cross: '#fff0bc', auto: '#a4bed1',
  },
  Paper: {
    empty: '#fffcf2', fill: '#192337', grid: '#9097a3', guide: '#4085ff', cursor: '#ff8000',
    cross: '#80411b', auto: '#576273', clue: '#142138', complete: '#246a51', navigation: '#003fb0',
    mark: '#8a2366', mistake: '#d62b42',
  },
};

export function useBoardColors() {
  const { themeId } = useTheme();
  const preset = usePersistentRef('board_preset', 'Theme');
  const edits = usePersistentRef<Record<string, Partial<Palette>>>('board_colors', {});
  const strength = usePersistentRef('board_guide_strength', 18);
  const active = computed(() => preset.value === 'Theme'
    ? themeId.value === 'max-contrast' ? 'Contrast' : 'Midnight'
    : preset.value);
  const colors = computed(() => {
    const palette = { ...boardPresets[active.value]!, ...edits.value[active.value] };
    return { ...palette, count: palette.count ?? palette.cursor };
  });

  function change(key: keyof Palette, value: string) {
    edits.value[active.value] = { ...edits.value[active.value], [key]: value };
  }
  function reset() {
    delete edits.value[active.value];
    strength.value = 18;
  }
  function cycle() {
    const names = Object.keys(boardPresets);
    preset.value = names[(names.indexOf(active.value) + 1) % names.length]!;
  }
  const style = computed(() => {
    const c = colors.value;
    const countLightness = [1, 3, 5].reduce((sum, i, j) =>
      sum + parseInt(c.count.slice(i, i + 2), 16) * [0.299, 0.587, 0.114][j]!, 0);
    return {
      '--board-empty': c.empty, '--board-cursor': c.cursor, '--board-mark': c.mark,
      '--board-navigation': c.navigation, '--board-count': c.count,
      '--board-count-text': countLightness > 145 ? '#000' : '#fff',
      '--board-guide': `color-mix(in srgb, ${c.guide} ${strength.value}%, transparent)`,
      '--color-grid-cell-filled': c.fill, '--color-grid-line-thin': c.grid,
      '--color-grid-line-thick': `color-mix(in srgb, ${c.grid}, ${c.clue})`,
      '--color-grid-x-mark': c.cross, '--color-grid-x-mark-auto': c.auto,
      '--color-grid-clue-text': c.clue, '--color-grid-clue-text-complete': c.complete,
      '--color-grid-mistake-bg': c.mistake, '--color-grid-x-mark-wrong': c.mistake,
    };
  });
  return { preset, active, colors, strength, change, cycle, reset, style };
}
