import { onBeforeUnmount, onMounted, ref } from 'vue';

// Read only Valve's vendor-defined controller reports, never its mouse or keyboard collections.
// Packet layout: SDL src/joystick/hidapi/steam/controller_structs.h (TritonMTUNoQuat).
type Device = EventTarget & {
  vendorId: number;
  productId: number;
  opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
};
type Filter = { vendorId: number; productId: number; usagePage: number };
type HID = { getDevices(): Promise<Device[]>; requestDevice(options: { filters: Filter[] }): Promise<Device[]> };

const filters = [0x1304, 0x1305, 0x1302, 0x1303].map(productId => ({
  vendorId: 0x28de, productId, usagePage: 0xff00,
}));

// Bit numbers in browser order: ABXY, shoulders, triggers, view/menu, sticks, D-pad.
const bits = [0, 1, 2, 3, 19, 9, 27, 23, 6, 14, 15, 5, 13, 10, 12, 11];

export function useSteamController() {
  const hid = (navigator as Navigator & { hid?: HID }).hid;
  const status = ref('');
  const listening = ref(false);
  const busy = ref(false);
  const devices: Device[] = [];
  const pad = {
    id: 'Steam Controller', index: -2, mapping: 'standard',
    buttons: bits.map(() => ({ pressed: false })), axes: [0, 0, 0],
  };
  let lastReport = -Infinity;

  function read(event: Event) {
    const { reportId, data } = event as Event & { reportId: number; data: DataView };
    if (![0x42, 0x45, 0x47].includes(reportId) || data.byteLength < 17) return;
    const flags = data.getUint32(1, true);
    bits.forEach((bit, i) => { pad.buttons[i]!.pressed = !!(flags & (1 << bit)); });
    pad.buttons[6]!.pressed ||= data.getInt16(5, true) > 18000;
    pad.buttons[7]!.pressed ||= data.getInt16(7, true) > 18000;
    pad.axes[0] = data.getInt16(9, true) / 32768;
    pad.axes[1] = -data.getInt16(11, true) / 32768;
    pad.axes[2] = data.getInt16(13, true) / 32768;
    lastReport = performance.now();
  }

  const resumeKey = 'nonogram_steam_product';

  function closeDevices() {
    for (const device of devices.splice(0)) {
      device.removeEventListener('inputreport', read);
      if (device.opened) void device.close().catch(() => {});
    }
    lastReport = -Infinity;
    listening.value = false;
    status.value = '';
  }

  function disconnect() {
    sessionStorage.removeItem(resumeKey);
    closeDevices();
  }

  async function connect(productId?: number) {
    if (!hid) {
      status.value = 'Direct input requires WebHID. Open this local URL in Chrome or Edge.';
      return;
    }
    busy.value = true;
    try {
      // A reload may reopen granted devices, but never launch a permission prompt.
      const selected = productId
        ? (await hid.getDevices()).filter(d => d.vendorId === 0x28de && d.productId === productId)
        : await hid.requestDevice({ filters });
      for (const device of selected) {
        try {
          if (!device.opened) await device.open();
          device.addEventListener('inputreport', read);
          devices.push(device);
        } catch { /* Some receivers expose multiple interfaces. Try the others. */ }
      }
      listening.value = devices.length > 0;
      if (devices.length) sessionStorage.setItem(resumeKey, String(devices[0]!.productId));
      status.value = listening.value ? '' : selected.length ? 'Could not open the receiver.' :
        productId ? 'Receiver unavailable. Reconnect it and choose Connect Steam Controller.' : 'No device selected.';
    } catch {
      status.value = 'Device access blocked. Try the local URL in Chrome or Edge.';
    } finally {
      busy.value = false;
    }
  }

  onMounted(() => {
    const id = Number(sessionStorage.getItem(resumeKey));
    if (filters.some(filter => filter.productId === id)) void connect(id);
  });
  onBeforeUnmount(closeDevices);
  return { connect, disconnect, status, listening, busy, current: () => performance.now() - lastReport < 500 ? pad : null };
}
