import { createContext, useContext } from 'react';

/**
 * True for the subtree rendered INSIDE a web {@link Dialog} card.
 *
 * The Dialog is a centered overlay PORTALED to `<body>`, so it never sits behind
 * the Electron nav rail. Descendants (notably {@link Screen}) must therefore SKIP
 * the desktop rail inset — otherwise `Screen`'s rail-width left padding crams the
 * dialog's form into a narrow right strip and its content overflows the card
 * (the add-friend / add-circle sizing bug). Mirrors `SidePanelContext`. Defaults
 * to `false`: native renders no Dialog (the stub is null) and a standalone browser
 * has no rail, so it stays a no-op there.
 */
export const DialogContext = createContext(false);

/** Whether the current subtree is rendered inside a web Dialog card. */
export function useInsideDialog(): boolean {
  return useContext(DialogContext);
}
