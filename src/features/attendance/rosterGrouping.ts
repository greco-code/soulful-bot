export const MANUAL_GUEST_SUFFIX_RE = / \(\+1(?: #[2-9]\d*)?\)$/;

export function isManualGuestRow(row: {
  user_id: string | null;
  guest_of_user_id: string | null;
  name: string;
}): boolean {
  return (
    row.user_id === null && row.guest_of_user_id === null && MANUAL_GUEST_SUFFIX_RE.test(row.name)
  );
}

export function isManualGuestOf(
  row: { user_id: string | null; guest_of_user_id: string | null; name: string },
  hostName: string,
): boolean {
  if (!isManualGuestRow(row)) {
    return false;
  }

  const stripped = row.name.replace(MANUAL_GUEST_SUFFIX_RE, '');

  return stripped.toLocaleLowerCase('ru-RU') === hostName.toLocaleLowerCase('ru-RU');
}

export function formatGuestDisplayName(name: string): string {
  return name.replace(/ \(\+1 #[2-9]\d*\)$/, ' (+1)');
}

export interface RawRosterAttendee {
  id: number;
  name: string;
  user_id: string | null;
  guest_of_user_id: string | null;
  username?: string | null;
}

export interface GroupedRosterEntry {
  name: string;
  username: string;
  guest: boolean;
  playerNumber?: number;
}

export function groupAndOrderRoster(rows: readonly RawRosterAttendee[]): GroupedRosterEntry[] {
  const ordered = [...rows].sort((a, b) => a.id - b.id);
  const telegramGuestsByHost = new Map<string, RawRosterAttendee[]>();
  const manualGuestsByHost = new Map<string, RawRosterAttendee[]>();
  const manualHostsByLowerName = new Map<string, RawRosterAttendee>();

  for (const row of ordered) {
    if (row.user_id === null && row.guest_of_user_id === null && !isManualGuestRow(row)) {
      const key = row.name.toLocaleLowerCase('ru-RU');

      if (!manualHostsByLowerName.has(key)) {
        manualHostsByLowerName.set(key, row);
      }
    }
  }

  const hosts: RawRosterAttendee[] = [];

  for (const row of ordered) {
    if (row.guest_of_user_id !== null) {
      const list = telegramGuestsByHost.get(row.guest_of_user_id) ?? [];

      list.push(row);
      telegramGuestsByHost.set(row.guest_of_user_id, list);
      continue;
    }

    if (isManualGuestRow(row)) {
      const hostKey = row.name.replace(MANUAL_GUEST_SUFFIX_RE, '').toLocaleLowerCase('ru-RU');

      if (manualHostsByLowerName.has(hostKey)) {
        const list = manualGuestsByHost.get(hostKey) ?? [];

        list.push(row);
        manualGuestsByHost.set(hostKey, list);
        continue;
      }
    }

    hosts.push(row);
  }

  const result: GroupedRosterEntry[] = [];
  let playerNumber = 0;

  for (const host of hosts) {
    const isOrphanManualGuest = isManualGuestRow(host);

    if (isOrphanManualGuest) {
      result.push({
        name: formatGuestDisplayName(host.name),
        username: '',
        guest: true,
      });
      continue;
    }

    playerNumber++;
    result.push({
      name: host.name,
      username: host.username ?? '',
      guest: false,
      playerNumber,
    });

    if (host.user_id !== null) {
      const tgGuests = telegramGuestsByHost.get(host.user_id) ?? [];

      for (const guest of tgGuests) {
        result.push({
          name: formatGuestDisplayName(guest.name),
          username: '',
          guest: true,
        });
      }

      telegramGuestsByHost.delete(host.user_id);
    } else {
      const hostKey = host.name.toLocaleLowerCase('ru-RU');
      const mGuests = manualGuestsByHost.get(hostKey) ?? [];

      for (const guest of mGuests) {
        result.push({
          name: formatGuestDisplayName(guest.name),
          username: '',
          guest: true,
        });
      }

      manualGuestsByHost.delete(hostKey);
    }
  }

  // Append any orphan Telegram guests whose host row wasn't present (defensive)
  for (const leftovers of telegramGuestsByHost.values()) {
    for (const guest of leftovers) {
      result.push({
        name: formatGuestDisplayName(guest.name),
        username: '',
        guest: true,
      });
    }
  }

  return result;
}
