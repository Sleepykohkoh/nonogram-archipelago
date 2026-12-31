<script setup lang="ts">
  import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
  import { completedClues, hasForcedMove } from '~/utils/nonogram';
  import type { Cell, Mark } from '~/utils/nonogram';

  const props = defineProps<{
    preview?: boolean; // Compact fixed-size board for Settings live color preview
    clueSize?: number; // Clue font size percentage (75–150)
    rows: number;
    cols: number;
    rowClues: number[][];
    colClues: number[][];
    player: Mark[][];
    solution?: Cell[][];
    showMistakes?: boolean;
    isAutoX?: (r: number, c: number) => boolean; // True when cell should show an automatic X
    greyCompletedHints?: boolean;
    showDebugGrid?: boolean;
    dragPainting?: boolean;
    isRowHintRevealed?: (rowIndex: number) => boolean;
    isColHintRevealed?: (colIndex: number) => boolean;
    mobileCellMode?: 'fill' | 'x' | 'maybe'; // For mobile mode toggle
    cursorRow?: number; // Active cursor cell (-1 to hide; shared by D-pad, keyboard, gamepad)
    counted?: Map<number, number>; // Cell index -> 1-based count order for the cell ruler overlay
    navigation?: boolean; // Highlight clue lines that have a logically forced move
    cursorCol?: number;
    highlightLines?: boolean; // Highlight active row/column + clues (cursor and mouse hover)
    fullGuides?: boolean; // Extend guide strips across the grid cells (classic crosshair) instead of stopping at clues
    availableWidth?: number; // Container width from ScrollableGrid for auto-fit sizing
    availableHeight?: number; // Container height from ScrollableGrid for auto-fit sizing
    disabled?: boolean; // Disable interactions when puzzle is failed or completed
  }>();

  const emit = defineEmits<{
    (e: 'hover', r: number, c: number): void;
    (e: 'leave'): void;
    (e: 'cell', r: number, c: number, mode: 'fill' | 'x' | 'erase' | 'maybe'): void;
  }>();

  // Drag painting state
  const isDragging = ref(false);
  const dragMode = ref<'fill' | 'x' | 'erase' | 'maybe' | null>(null);
  const dragStartCell = ref<{ r: number; c: number } | null>(null);

  // Global pointer up handler for when pointer is released outside grid
  function handleGlobalPointerUp() {
    if (isDragging.value) {
      isDragging.value = false;
      dragMode.value = null;
      dragStartCell.value = null;
    }
  }

  // Track if component is mounted (client-side)
  const isMounted = ref(false);

  const rootEl = ref<HTMLElement | null>(null);

  // Add global event listeners
  onMounted(() => {
    isMounted.value = true;
    document.addEventListener('pointerup', handleGlobalPointerUp);
    void nextTick(measureXhair);
  });

  onUnmounted(() => {
    document.removeEventListener('pointerup', handleGlobalPointerUp);
  });

  const colDepth = computed(() => Math.max(1, ...props.colClues.map((c) => c.length)));
  const rowDepth = computed(() => Math.max(1, ...props.rowClues.map((r) => r.length)));
  // Pointer hover crosshair. Same idea as the mobile D-pad cursor: on large grids it is hard to
  // tell which row and column a cell belongs to. Gated on a real hover-capable pointer so touch
  // devices, where a stray mouse event would leave the highlight stuck, keep the cursor behaviour.
  const hoverRow = ref(-1);
  const hoverCol = ref(-1);
  const hoverCapable = ref(false);
  onMounted(() => {
    hoverCapable.value = typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches;
  });

  watch(() => [props.cursorRow, props.cursorCol], () => {
    if (cursorGuides.value) onGridMouseLeave();
  });
  // Pointer hover drives the crosshair while over the grid; moving the active cursor clears
  // hover so cursor and mouse guides stay out of each other's way.
  const xRow = computed(() => (hoverRow.value >= 0 ? hoverRow.value : (props.cursorRow ?? -1)));
  const xCol = computed(() => (hoverCol.value >= 0 ? hoverCol.value : (props.cursorCol ?? -1)));

  const cursorGuides = computed(() => (props.cursorRow ?? -1) >= 0 && (props.cursorCol ?? -1) >= 0);
  const xhairOn = computed(() => (props.highlightLines ?? true) && xRow.value >= 0 && xCol.value >= 0);

  const CELL_FLOOR = 6;
  // Fit the cells and clue gutters together so larger numbers never overlap.
  const layout = computed(() => {
    const safeCols = Math.max(1, props.cols);
    const safeRows = Math.max(1, props.rows);
    const width = (props.availableWidth ?? 0) - 24;
    const height = (props.availableHeight ?? 0) - 24;
    const scale = (props.clueSize ?? 100) / 100;
    const maxCell = Math.floor(Math.min(width / safeCols, height / safeRows));
    let cell = props.preview ? 24 : Number.isFinite(maxCell) ? Math.max(CELL_FLOOR, maxCell) : CELL_FLOOR;
    for (;; cell--) {
      const font = Math.min(cell * 0.8, Math.min(40, Math.max(12, cell * 0.42)) * scale);
      const rowStep = Math.max(16, cell * 0.6, font * 1.3);
      const colStep = Math.max(14, cell * 0.5, font * 1.15);
      if (props.preview || cell <= CELL_FLOOR ||
          (cell * safeCols + rowStep * rowDepth.value <= width &&
           cell * safeRows + colStep * colDepth.value <= height)) {
        return { cell, font, rowStep, colStep };
      }
    }
  });
  const cellSize = computed(() => layout.value.cell);

  const groupSize = 5;
  const padPx = 8; // matches p-2 = 0.5rem = 8px

  const boardW = computed(() => props.cols * cellSize.value);
  const boardH = computed(() => props.rows * cellSize.value);

  function isThick(i: number) {
    return i > 0 && i % groupSize === 0;
  }

  // Prevent double event firing on mobile (touchstart then pointerdown)
  let lastTouchTime = 0;
  let clearingMarks = false;
  function onPointerDown(e: PointerEvent | TouchEvent, r: number, c: number) {
    // Ignore all clicks when disabled
    if (props.disabled) return;

    const now = Date.now();
    const mouse = e.type === 'pointerdown' && (e as PointerEvent).pointerType !== 'touch';
    const mobile = window.innerWidth < 1024 && !mouse;
    if (mobile && e.type === 'pointerdown') {
      // On mobile, ignore pointerdown entirely (handle only touchstart)
      return;
    }
    if (e.type === 'touchstart') {
      lastTouchTime = now;
    } else if (e.type === 'pointerdown' && now - lastTouchTime < 500) {
      // Ignore pointerdown if a touch event just happened
      return;
    }
    e.preventDefault();

    if (mouse) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      emit('hover', r, c);
    }

    // On mobile, use the toggle for mode
    let mode: 'fill' | 'x' | 'erase' | 'maybe';
    if (mobile && props.mobileCellMode) {
      mode = props.mobileCellMode;
    } else {
      const erase = (e as PointerEvent).shiftKey;
      if (erase) mode = 'erase';
      else if ((e as PointerEvent).button === 1) mode = 'maybe'; // middle click = diamond mark
      else if ((e as PointerEvent).button === 2) mode = 'x';
      else mode = 'fill';
    }

    // Keep the first cell's mark/clear intent for the entire pointer or touch stroke.
    if (props.dragPainting) {
      clearingMarks = mode === 'maybe' && props.player[r]?.[c] === 'maybe';
      isDragging.value = true;
      dragMode.value = mode;
      dragStartCell.value = { r, c };
    }

    emit('cell', r, c, mode);
  }

  // Ref for the grid container
  const gridRef = ref<HTMLElement | null>(null);
  const xhairV = ref<Record<string, string> | null>(null);
  const xhairH = ref<Record<string, string> | null>(null);
  function measureXhair() {
    if (typeof window === 'undefined' || !xhairOn.value || !rootEl.value || !gridRef.value) {
      xhairV.value = null;
      xhairH.value = null;
      return;
    }
    const g = gridRef.value.getBoundingClientRect();
    const root = rootEl.value.getBoundingClientRect();
    const cs = cellSize.value;
    const cx = g.left - root.left + Math.max(0, xCol.value) * cs;
    const cy = g.top - root.top + Math.max(0, xRow.value) * cs;
    // By default, guides stop at the clue gutter edge; optional fullGuides extends them across cells.
    const height = props.fullGuides ? root.height : g.top - root.top;
    const width = props.fullGuides ? root.width : g.left - root.left;
    xhairV.value = { left: `${cx}px`, top: '0px', width: `${cs}px`, height: `${height}px` };
    xhairH.value = { left: '0px', top: `${cy}px`, width: `${width}px`, height: `${cs}px` };
  }
  watch(
    [xRow, xCol, layout, xhairOn, cursorGuides, () => props.fullGuides, rowDepth, colDepth, () => props.rows, () => props.cols],
    () => void nextTick(measureXhair),
    { immediate: true },
  );

  // Track the hovered cell from the grid container rather than per-cell listeners: one handler
  // instead of rows*cols of them, which matters on a 50x50 board.
  function onGridMouseMove(e: PointerEvent) {
    if (e.pointerType === 'touch' || (!hoverCapable.value && e.pointerType !== 'mouse')) return;
    const grid = gridRef.value;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const r = Math.floor((e.clientY - rect.top) / cellSize.value);
    const c = Math.floor((e.clientX - rect.left) / cellSize.value);
    const inside = r >= 0 && r < props.rows && c >= 0 && c < props.cols;
    if (inside) emit('hover', r, c);
    hoverRow.value = inside ? r : -1;
    hoverCol.value = inside ? c : -1;
  }

  function onGridMouseLeave() {
    hoverRow.value = -1;
    hoverCol.value = -1;
  }

  function onTouchMove(e: TouchEvent) {
    if (!props.dragPainting || !isDragging.value || !dragMode.value) return;
    e.preventDefault();
    // Use the grid container for coordinates
    const grid = gridRef.value;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const touch = e.touches[0];
    const x = touch.clientX - rect.left;
    const y = touch.clientY - rect.top;
    const r = Math.floor(y / cellSize.value);
    const c = Math.floor(x / cellSize.value);
    if (r >= 0 && r < props.rows && c >= 0 && c < props.cols) {
      onPointerMove(e as any, r, c);
    }
  }

  function onTouchEnd(e: TouchEvent) {
    if (props.dragPainting && isDragging.value) {
      e.preventDefault();
      isDragging.value = false;
      dragMode.value = null;
      dragStartCell.value = null;
    }
  }

  function onPointerMove(e: PointerEvent, r: number, c: number) {
    if (!props.dragPainting || !isDragging.value || !dragMode.value) return;

    e.preventDefault();

    // Paint the current cell if we've moved to a different cell
    if (!dragStartCell.value || r !== dragStartCell.value.r || c !== dragStartCell.value.c) {
      // Paint cells whose state differs from the target so you can re-drag over
      // already-treated cells; skip cells already in the target state (avoid toggling them off).
      const currentCellState = props.player[r][c];
      const shouldPaint = clearingMarks ? currentCellState === 'maybe' : currentCellState !== dragMode.value;

      if (shouldPaint) {
        emit('cell', r, c, clearingMarks ? 'erase' : dragMode.value);
      }

      dragStartCell.value = { r, c };
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (props.dragPainting && isDragging.value) {
      e.preventDefault();
      isDragging.value = false;
      dragMode.value = null;
      dragStartCell.value = null;
    }
  }

  function isWrongFill(r: number, c: number) {
    if (!props.showMistakes || !props.solution) return false;
    return props.player[r][c] === 'fill' && props.solution[r][c] === 0;
  }

  function isWrongX(r: number, c: number) {
    return !!props.showMistakes && props.player[r]?.[c] === 'x' && props.solution?.[r]?.[c] === 1;
  }

  function shouldAutoX(r: number, c: number) {
    return props.isAutoX?.(r, c) ?? false;
  }

  const visibleMarks = computed(() => props.player.map((row, r) =>
    row.map((mark, c) => shouldAutoX(r, c) ? 'x' as const : mark)));

  function analyzeLines<T>(analyze: (clues: number[], marks: Mark[]) => T) {
    const marks = visibleMarks.value;
    return {
      rows: props.rowClues.map((clues, r) => props.isRowHintRevealed?.(r) === false ? undefined : analyze(clues, marks[r]!)),
      cols: props.colClues.map((clues, c) => props.isColHintRevealed?.(c) === false ? undefined : analyze(clues, marks.map(row => row[c]!))),
    };
  }
  const navigation = computed(() => props.navigation ? analyzeLines(hasForcedMove) : undefined);
  const completed = computed(() => props.greyCompletedHints ? analyzeLines(completedClues) : undefined);

</script>

<template>
  <div
    ref="rootEl"
    class="select-none relative board-surface"
    :class="{ 'cursor-guides': !fullGuides }"
    :style="{
      '--clue-font': layout.font + 'px',
      '--cell': `${cellSize}px`,
      display: 'inline-block',
      minWidth: 'max-content',
      touchAction: 'none', // Always prevent scrolling on grid for mobile drag
    }"
  >
    <!-- Whole thing is a 2x2 grid: [corner | col clues] / [row clues | board] -->
    <div
      class="grid gap-1 sm:gap-2 relative z-[1]"
      :style="{
        gridTemplateColumns: `auto auto`,
        gridTemplateRows: `auto auto`,
      }"
    >
      <!-- corner: sized by rowDepth and colDepth so clue grids align -->
      <div
        class="bg-neutral-950/40 border border-neutral-900 invisible"
        :style="{
          width: rowDepth * layout.rowStep + 'px',
          height: colDepth * layout.colStep + 'px',
        }"
      />

      <!-- column clues (grid: rows=colDepth, cols=cols) -->
      <div :style="{ paddingLeft: padPx + 'px' }">
        <div
          class="grid"
          :style="{
            gridTemplateColumns: `repeat(${cols}, var(--cell))`,
            gridTemplateRows: `repeat(${colDepth}, ${layout.colStep}px)`,
          }"
        >
          <template v-for="i in colDepth" :key="`row-${i}`">
            <div
              v-for="c in cols"
              :key="`col-${c}-r-${i}`"
              class="flex items-center justify-center board-clue leading-none"
              :class="[
                (() => {
                  const clueArray = colClues[c - 1];
                  if (!clueArray) return 'clue-text-default';
                  const clueIndex = i - 1 - (colDepth - clueArray.length);
                  if (clueIndex >= 0 && clueIndex < clueArray.length) {
                    const isComplete = completed?.cols[c - 1]?.[clueIndex];
                    return isComplete ? 'clue-text-complete' : 'clue-text-default';
                  }
                  return 'clue-text-default';
                })(),
                { 'xhair-clue': xhairOn && c - 1 === xCol, 'nav-clue': navigation?.cols[c - 1] },
              ]"
            >
              <!-- show from bottom, hide 0 clues -->
              {{
                (() => {
                  const clueArray = colClues[c - 1];
                  if (!clueArray) return '';
                  const clueIndex = i - 1 - (colDepth - clueArray.length);
                  if (clueIndex >= 0 && clueIndex < clueArray.length) {
                    const clueValue = clueArray[clueIndex];
                    if (clueValue === 0) return ''; // Hide 0 clues
                    const isRevealed = props.isColHintRevealed?.(c - 1) ?? true;
                    return isRevealed ? clueValue : '?';
                  }
                  return '';
                })()
              }}
            </div>
          </template>
        </div>
      </div>

      <!-- row clues (grid: rows=rows, cols=rowDepth) -->
      <div class="overflow-hidden" :style="{ paddingTop: padPx + 'px' }">
        <div
          class="grid"
          :style="{
            gridTemplateRows: `repeat(${rows}, var(--cell))`,
            gridTemplateColumns: `repeat(${rowDepth}, ${layout.rowStep}px)`,
          }"
        >
          <template v-for="r in rows" :key="`row-${r}`">
            <div
              v-for="i in rowDepth"
              :key="`row-${r}-c-${i}`"
              class="flex items-center justify-center board-clue leading-none"
              :class="[
                (() => {
                  const clueArray = rowClues[r - 1];
                  if (!clueArray) return 'clue-text-default';
                  const clueIndex = i - 1 - (rowDepth - clueArray.length);
                  if (clueIndex >= 0 && clueIndex < clueArray.length) {
                    const isComplete = completed?.rows[r - 1]?.[clueIndex];
                    return isComplete ? 'clue-text-complete' : 'clue-text-default';
                  }
                  return 'clue-text-default';
                })(),
                { 'xhair-clue': xhairOn && r - 1 === xRow, 'nav-clue': navigation?.rows[r - 1] },
              ]"
            >
              <!-- show from right, hide 0 clues -->
              {{
                (() => {
                  const clueArray = rowClues[r - 1];
                  if (!clueArray) return '';
                  const clueIndex = i - 1 - (rowDepth - clueArray.length);
                  if (clueIndex >= 0 && clueIndex < clueArray.length) {
                    const clueValue = clueArray[clueIndex];
                    if (clueValue === 0) return ''; // Hide 0 clues
                    const isRevealed = props.isRowHintRevealed?.(r - 1) ?? true;
                    return isRevealed ? clueValue : '?';
                  }
                  return '';
                })()
              }}
            </div>
          </template>
        </div>
      </div>

      <!-- board (grid: rows x cols) -->
      <!-- The top-row counter extends into the clue area. -->
      <div class="min-w-0 min-h-0">
        <div class="relative p-2">
          <!-- SVG Grid overlay (pixel-perfect) -->
          <svg
            class="pointer-events-none absolute z-[2]"
            :style="{
              left: `${padPx}px`,
              top: `${padPx}px`,
              width: `${boardW}px`,
              height: `${boardH}px`,
            }"
            :viewBox="`0 0 ${boardW} ${boardH}`"
            shape-rendering="crispEdges"
          >
            <!-- OUTER BORDER (half-pixel inset so all sides render the same) -->
            <line x1="0.5" y1="0.5" :x2="boardW - 0.5" y2="0.5" :stroke="`var(--color-grid-line-thin)`" stroke-width="1" />
            <line x1="0.5" y1="0.5" x2="0.5" :y2="boardH - 0.5" :stroke="`var(--color-grid-line-thin)`" stroke-width="1" />
            <line x1="0.5" :y1="boardH - 0.5" :x2="boardW - 0.5" :y2="boardH - 0.5" :stroke="`var(--color-grid-line-thin)`" stroke-width="1" />
            <line :x1="boardW - 0.5" y1="0.5" :x2="boardW - 0.5" :y2="boardH - 0.5" :stroke="`var(--color-grid-line-thin)`" stroke-width="1" />

            <!-- INTERNAL vertical lines at cell boundaries -->
            <template v-for="i in cols - 1" :key="`v-${i}`">
              <line
                :x1="i * cellSize"
                y1="0"
                :x2="i * cellSize"
                :y2="boardH"
                :stroke="isThick(i) ? `var(--color-grid-line-thick)` : `var(--color-grid-line-thin)`"
                :stroke-width="isThick(i) ? 2 : 1"
              />
            </template>

            <!-- INTERNAL horizontal lines at cell boundaries -->
            <template v-for="i in rows - 1" :key="`h-${i}`">
              <line
                x1="0"
                :y1="i * cellSize"
                :x2="boardW"
                :y2="i * cellSize"
                :stroke="isThick(i) ? `var(--color-grid-line-thick)` : `var(--color-grid-line-thin)`"
                :stroke-width="isThick(i) ? 2 : 1"
              />
            </template>
          </svg>

          <!-- Clickable cells -->
          <div
            ref="gridRef"
            class="grid relative"
            :style="{
              gridTemplateColumns: `repeat(${cols}, ${cellSize}px)`,
              gridTemplateRows: `repeat(${rows}, ${cellSize}px)`,
            }"
            @contextmenu.prevent
            @pointermove="onGridMouseMove"
            @pointerleave="onGridMouseLeave(); $emit('leave')"
            @auxclick.prevent
            @touchmove="onTouchMove"
            @touchend="onTouchEnd"
            @touchcancel="onTouchEnd"
          >
            <button
              v-for="idx in rows * cols"
              :key="idx"
              class="relative flex items-center justify-center transition active:scale-[0.98]"
              :class="{
                'count-cell': counted?.has(idx - 1),
                'count-start': counted?.get(idx - 1) === 1,
                'board-cursor':
                  (cursorRow === Math.floor((idx - 1) / cols) && cursorCol === (idx - 1) % cols) ||
                  ((highlightLines ?? true) && hoverRow === Math.floor((idx - 1) / cols) && hoverCol === (idx - 1) % cols),
              }"
              :style="{
                backgroundColor: (() => {
                  const r = Math.floor((idx - 1) / cols);
                  const c = (idx - 1) % cols;
                  const playerRow = player[r];
                  if (!playerRow) {
                    return 'transparent';
                  }
                  const v = playerRow[c];
                  const wrongFill = isWrongFill(r, c);

                  if (wrongFill) return `var(--color-grid-mistake-bg)`;
                  if (v === 'fill') return `var(--color-grid-cell-filled)`;
                  return 'transparent';
                })(),
              }"
              @pointerdown="(e) => onPointerDown(e as PointerEvent, Math.floor((idx - 1) / cols), (idx - 1) % cols)"
              @pointermove="(e) => onPointerMove(e as PointerEvent, Math.floor((idx - 1) / cols), (idx - 1) % cols)"
              @pointerup="(e) => onPointerUp(e as PointerEvent)"
              @touchstart="(e) => onPointerDown(e as TouchEvent, Math.floor((idx - 1) / cols), (idx - 1) % cols)"
            >
              <span v-if="counted?.size && counted.get(idx - 1) === counted.size"
                class="cell-count pointer-events-none tabular-nums"
                :class="{ 'over-clue': idx <= cols }"
              >{{ counted.size }}</span>
              <span
                v-if="player[Math.floor((idx - 1) / cols)]?.[(idx - 1) % cols] === 'x' || shouldAutoX(Math.floor((idx - 1) / cols), (idx - 1) % cols)"
                class="cell-mark font-bold"
                :style="{
                  color: (() => {
                    const r = Math.floor((idx - 1) / cols);
                    const c = (idx - 1) % cols;
                    if (isWrongX(r, c)) return `var(--color-grid-x-mark-wrong)`;
                    if (shouldAutoX(r, c)) return `var(--color-grid-x-mark-auto)`;
                    return `var(--color-grid-x-mark)`;
                  })(),
                }"
              >
                ✕
              </span>
              <span
                v-else-if="player[Math.floor((idx - 1) / cols)]?.[(idx - 1) % cols] === 'maybe'"
                class="cell-mark diamond-mark pointer-events-none"
                role="img" :aria-label="$t('aria.diamondMark')"
              />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="xhairOn && xhairV" class="xhair-strip column-guide" :style="xhairV" />
    <div v-if="xhairOn && xhairH" class="xhair-strip row-guide" :style="xhairH" />
  </div>
</template>

<style scoped>
.board-surface {
  background: var(--board-empty);
  border-radius: 5px;
  isolation: isolate;
}
.board-clue,
.cell-count {
  font-family: Arial, Helvetica, sans-serif;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}
.board-clue {
  font-size: var(--clue-font);
}
.cell-mark {
  font-size: clamp(6px, calc(var(--cell) * 0.62), 90px);
  line-height: 1;
}
.cell-count {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  z-index: 4;
  min-width: 100%;
  padding: 0 0.12em;
  border-radius: 0.15em;
  background: color-mix(in srgb, var(--board-count) 78%, transparent);
  text-shadow: 0 0 3px var(--board-count);
  color: var(--board-count-text);
  font-size: clamp(10px, calc(var(--cell) * 0.42), 56px);
  line-height: 1.4;
}
.cell-count.over-clue {
  background: color-mix(in srgb, var(--board-count) 45%, transparent);
}
.diamond-mark {
  width: 43%;
  height: 43%;
  border: max(1px, calc(var(--cell) * 0.09)) solid var(--board-mark);
  border-radius: 28%;
  transform: rotate(45deg);
}
.count-cell::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: color-mix(in srgb, var(--board-count) 22%, transparent);
}
.count-start,
.board-cursor {
  position: relative;
  z-index: 3;
}
.board-cursor {
  z-index: 4;
}
.count-start::after,
.board-cursor::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  border: clamp(1px, calc(var(--cell) * 0.10), 4px) solid var(--board-cursor);
  border-radius: min(6px, calc(var(--cell) * 0.14));
  background: color-mix(in srgb, var(--board-cursor) 12%, transparent);
  box-shadow: 0 0 5px color-mix(in srgb, var(--board-cursor) 45%, transparent);
}
.count-start::after {
  border-color: color-mix(in srgb, var(--board-cursor), white 60%);
  box-shadow: inset 0 0 0 2px var(--board-cursor), 0 0 5px var(--board-cursor);
}
.nav-clue {
  color: var(--board-navigation) !important;
  font-weight: 700;
}
.cursor-guides .xhair-clue {
  text-shadow: var(--board-clue-shadow, 0 1px 3px var(--board-empty));
}
.cursor-guides .xhair-strip {
  background: color-mix(in srgb, var(--board-cursor) 65%, var(--board-guide));
}
.cursor-guides .column-guide {
  border-radius: 6px 6px 0 0;
}
.cursor-guides .row-guide {
  border-radius: 6px 0 0 6px;
}
.xhair-strip {
  position: absolute;
  background: var(--board-guide);
  pointer-events: none;
  z-index: 0;
}
</style>
