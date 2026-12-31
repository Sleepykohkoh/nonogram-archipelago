import { Client, itemsHandlingFlags } from 'archipelago.js';
import { ref } from 'vue';

export const rewards = [
  { name: 'Random', cost: 25, filter: 'any' },
  { name: 'Useful or progression', cost: 50, filter: 'useful' },
  { name: 'Progression', cost: 100, filter: 'progression' },
] as const;

type Reward = typeof rewards[number];
type Wallet = { points: number; solved: string[] };

export function puzzlePoints(cells: number, flawless: boolean) {
  return Math.round((cells / 5) * (flawless ? 1.25 : 1));
}

async function requestHint(client: Client, reward: Reward) {
  const self = client.players.self;
  const known = (await self.fetchHints()).map(h => h.item);
  const hinted = new Set(known.filter(i => i.sender.slot === self.slot).map(i => i.locationId));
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
    if (client.items.hints.some(h => h.item.sender.slot === self.slot && h.item.locationId === id)) continue;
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

  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(wallet.value));
    } catch {
      message.value = 'Could not save points. This balance is temporary.';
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
      key = 'nonogram_hints_' + JSON.stringify([ap.room.seedName, self.team, self.slot]);
      wallet.value = JSON.parse(localStorage.getItem(key) ?? 'null') ?? { points: 0, solved: [] };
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

  function award(grid: number[][], mistakes: number) {
    if (status.value !== 'connected') return;
    const board = grid.map(row => row.join('')).join('/');
    earned.value = 0;
    if (wallet.value.solved.includes(board) || !board.includes('1')) return;
    earned.value = puzzlePoints(grid.length * grid[0]!.length, mistakes === 0);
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

  return { status, wallet, message, busy, playerName, earned, say, connect, disconnect: () => client?.socket.disconnect(), award, redeem };
}
