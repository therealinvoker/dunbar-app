/**
 * Minimal ambient types for `react-dom` (the app doesn't install `@types/react-dom`).
 * Covers only `createPortal`, which the web-only `Popover` uses to mount its overlay
 * onto `document.body` — escaping any transformed ancestor so its `position: fixed`
 * anchors to the viewport. Extend as needed if more of the DOM API is adopted.
 */
declare module 'react-dom' {
  import type { ReactNode, ReactPortal } from 'react';

  export function createPortal(
    children: ReactNode,
    container: Element | DocumentFragment,
    key?: string | null,
  ): ReactPortal;
}
