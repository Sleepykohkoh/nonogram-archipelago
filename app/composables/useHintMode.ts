import { Client, itemsHandlingFlags } from 'archipelago.js';
import { ref } from 'vue';
import type { Cell, Mark } from '~/utils/nonogram';

export const rewards = [
  { name: 'Random', cost: 25, filter: 'any' },
  { name: 'Useful or Progression', cost: 50, filter: 'useful' },
  { name: 'Progression', cost: 100, filter: 'progression' },
] as const;

type Reward = typeof rewards[number];
export type SavedHintBoard = {
  rows: number;
  cols: number;
  solution: Cell[][];
  player: Mark[][];
  mistakes: number;
};
type Wallet = { points: number; solved: string[]; board?: SavedHintBoard };

const WALLETS_STORAGE_KEY = 'nonogram_hint_wallets';
const VALID_MARKS = new Set<unknown>(['empty', 'fill', 'x', 'maybe']);

function sanitizeBoard(value: unknown): SavedHintBoard | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const b = value as Partial<SavedHintBoard>;
  const rows = b.rows;
  const cols = b.cols;
  if (
    typeof rows !== 'number' || typeof cols !== 'number' ||
    !Number.isInteger(rows) || !Number.isInteger(cols) ||
    rows < 5 || cols < 5 || rows > 50 || cols > 50
  ) {
    return undefined;
  }
  const validGrid = (grid: unknown, check: (cell: unknown) => boolean) =>
    Array.isArray(grid) &&
    grid.length === rows &&
    grid.every(row => Array.isArray(row) && row.length === cols && row.every(check));
  if (
    !validGrid(b.solution, c => c === 0 || c === 1) ||
    !(b.solution as Cell[][]).some(row => row.includes(1)) ||
    !validGrid(b.player, c => VALID_MARKS.has(c))
  ) {
    return undefined;
  }
  const mistakes = typeof b.mistakes === 'number' && Number.isFinite(b.mistakes) && b.mistakes >= 0
    ? Math.floor(b.mistakes)
    : 0;
  return {
    rows,
    cols,
    solution: b.solution as Cell[][],
    player: b.player as Mark[][],
    mistakes,
  };
}

function sanitizeWallet(value: unknown): Wallet {
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as Wallet).points === 'number' &&
    Number.isFinite((value as Wallet).points) &&
    Array.isArray((value as Wallet).solved)
  ) {
    const board = sanitizeBoard((value as Wallet).board);
    return {
      points: (value as Wallet).points,
      solved: (value as Wallet).solved.filter((s: unknown): s is string => typeof s === 'string'),
      ...(board ? { board } : {}),
    };
  }
  return { points: 0, solved: [] };
}

function readWalletContainer(): Record<string, Wallet> {
  try {
    const parsed = JSON.parse(localStorage.getItem(WALLETS_STORAGE_KEY) ?? 'null');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, Wallet> = {};
      for (const [k, v] of Object.entries(parsed)) {
        out[k] = sanitizeWallet(v);
      }
      return out;
    }
  } catch {
    // Corrupted storage should never block connecting to the seed.
  }
  return {};
}

export function puzzlePoints(cells: number, flawless: boolean) {
  return Math.round((cells / 5) * (flawless ? 1.25 : 1));
}

async function requestHint(client: Client, reward: Reward) {
  const self = client.players.self;
  const isSelf = (sender: { team: number; slot: number }) =>
    sender.team === self.team && sender.slot === self.slot;
  const known = (await self.fetchHints()).map(h => h.item);
  const hinted = new Set(known.filter(i => isSelf(i.sender)).map(i => i.locationId));
  const pool = client.room.missingLocations.filter(id => !hinted.has(id));

  // Draw without replacement. Only inspect item flags when a filter is requested.
  while (pool.length) {
    const batch: number[] = [];
    const size = reward.filter === 'any' ? 1 : 32;
    while (pool.length && batch.length < size) {
      batch.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
    }
    let id = batch[0];
    if (reward.filter !== 'any') {
      const items = await client.scout(batch, 0);
      id = items.find(i => i.progression || (reward.filter === 'useful' && i.useful))?.locationId;
    }
    if (id == null || !client.room.missingLocations.includes(id)) continue;
    if (client.items.hints.some(h => isSelf(h.item.sender) && h.item.locationId === id)) continue;
    const [item] = await client.scout([id], 2);
    return item;
  }
}

export function useHintMode(log: (text: string, type?: 'info' | 'chat' | 'error') => void = () => {}) {
  // Never attach the game client's checks, item handlers or DeathLink to a companion slot.
  let client: Client | undefined;
  let key = '';
  const status = ref<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const wallet = ref<Wallet>({ points: 0, solved: [] });
  const message = ref('');
  const busy = ref(false);
  const playerName = ref('');
  const earned = ref(0);

  function loadWallet(slotKey: string): Wallet {
    const container = readWalletContainer();
    if (slotKey in container) return container[slotKey]!;
    // Migrate legacy per-slot key if present.
    const legacyKey = 'nonogram_hints_' + slotKey;
    try {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy !== null) {
        const migrated = sanitizeWallet(JSON.parse(legacy));
        container[slotKey] = migrated;
        localStorage.setItem(WALLETS_STORAGE_KEY, JSON.stringify(container));
        localStorage.removeItem(legacyKey);
        return migrated;
      }
    } catch {
      // Ignore corrupted legacy entry.
    }
    return { points: 0, solved: [] };
  }

  function save() {
    if (!key) return;
    try {
      const container = readWalletContainer();
      container[key] = wallet.value;
      localStorage.setItem(WALLETS_STORAGE_KEY, JSON.stringify(container));
    } catch {
      message.value = 'Could not save points. This balance is temporary.';
    }
  }

  function clearData() {
    key = '';
    wallet.value = { points: 0, solved: [] };
    playerName.value = '';
    earned.value = 0;
    message.value = '';
    try {
      localStorage.removeItem(WALLETS_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors.
    }
  }

  async function connect(url: string, slot: string, password: string) {
    if (client) return;
    const ap = new Client({ debugLogVersions: false });
    client = ap;
    status.value = 'connecting';
    message.value = '';
    ap.messages.on('message', (text, nodes) => {
      if (client === ap) log(nodes.map(node => node.text).join('') || text, 'chat');
    });
    ap.socket.on('disconnected', () => {
      if (client !== ap) return;
      status.value = 'disconnected';
      client = undefined;
      busy.value = false;
      earned.value = 0;
      message.value = 'Disconnected. Reconnect to earn or spend points.';
    });
    try {
      await ap.login(url, slot, '', {
        password, items: itemsHandlingFlags.minimal, slotData: false, tags: ['HintGame', 'TextOnly'],
      });
      if (client !== ap) return;
      const self = ap.players.self;
      key = JSON.stringify([ap.room.seedName, self.team, self.slot]);
      wallet.value = loadWallet(key);
      playerName.value = self.alias + ' · ' + self.game;
      status.value = 'connected';
      log('Connected as ' + playerName.value);
    } catch (error) {
      if (client && client !== ap) return;
      ap.socket.disconnect();
      client = undefined;
      status.value = 'disconnected';
      message.value = String(error);
    }
  }

  async function say(text: string) {
    const ap = client;
    if (!ap?.authenticated) return;
    try {
      await ap.messages.say(text);
    } catch {
      if (client === ap) log('Could not send chat message.', 'error');
    }
  }

  function saveBoard(board: SavedHintBoard) {
    if (status.value !== 'connected' || !key) return;
    wallet.value.board = board;
    save();
  }

  function loadBoard(): SavedHintBoard | null {
    return sanitizeBoard(wallet.value.board) ?? null;
  }

  function award(grid: number[][], mistakes: number) {
    if (status.value !== 'connected' || !grid.length || !grid[0]?.length) return;
    const board = grid.map(row => row.join('')).join('/');
    earned.value = 0;
    if (wallet.value.solved.includes(board) || !board.includes('1')) return;
    earned.value = puzzlePoints(grid.length * grid[0].length, mistakes === 0);
    wallet.value.points += earned.value;
    wallet.value.solved.push(board);
    save();
  }

  async function redeem(reward: Reward) {
    const ap = client;
    if (!ap?.authenticated || busy.value || wallet.value.points < reward.cost) return;
    busy.value = true;
    message.value = 'Finding a hint…';
    // archipelago.js waits indefinitely if a server never replies to a scout.
    const timeout = setTimeout(() => ap.socket.disconnect(), 30000);
    try {
      const item = await requestHint(ap, reward);
      if (ap !== client) return;
      if (!item) {
        message.value = 'No matching unhinted locations remain. No points spent.';
        return;
      }
      message.value = item.locationName + ' → ' + item.name + ' for ' + item.receiver.alias;
      wallet.value.points -= reward.cost;
      save();
    } catch {
      if (ap === client) message.value = 'Could not confirm the hint. No points spent.';
    } finally {
      clearTimeout(timeout);
      if (ap === client) busy.value = false;
    }
  }

  return { status, wallet, message, busy, playerName, earned, say, connect, disconnect: () => client?.socket.disconnect(), clearData, saveBoard, loadBoard, award, redeem };
}
