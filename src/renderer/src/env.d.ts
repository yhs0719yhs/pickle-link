import type { PickleLinkApi } from '../../preload/index';

declare global {
  interface Window {
    picklelink?: PickleLinkApi;
  }
}

export {};
