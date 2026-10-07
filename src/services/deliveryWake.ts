// The application registers its worker at startup; service tests remain network-free.
let wake: (() => void) | undefined;

export function setDeliveryWake(callback: (() => void) | undefined): void {
  wake = callback;
}

export function wakeDeliveries(): void {
  wake?.();
}
