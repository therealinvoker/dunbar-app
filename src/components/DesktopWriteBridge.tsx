import { useEffect } from 'react';
import { Platform } from 'react-native';

import {
  createManualPerson,
  getPerson,
  setBirthday,
  setContactDetail,
  setMailingAddress,
  setNote,
} from '@/data/repository';
import {
  createFriend,
  updateFriend,
  type CreateFriendInput,
  type CreateFriendResult,
  type PersonFieldState,
  type UpdateFriendInput,
  type UpdateFriendResult,
  type WriteError,
  type WriteRepo,
} from '@/lib/desktop-write-bridge';

/**
 * Desktop (Electron web) WRITE bridge — the guest→host counterpart of `DesktopNavBridge`'s
 * `__dunbarImportCsv` and `DesktopSyncBridge`'s `__dunbarSyncDevices`. The Electron main process
 * runs the in-app MCP server and forwards `create_friend` / `update_friend` tool calls into this
 * app view (via `webContents.executeJavaScript`) so the REAL repository functions — with their
 * phone→E.164 / email normalization, initials, and birthday reschedule — do the writing.
 *
 * We expose two async functions on `window`. They always RESOLVE with a structured result
 * ({ ok:true, ... } | { ok:false, error }) — never reject — so the host reads a clean value back
 * over `executeJavaScript` even on failure. All decision logic (validation + fill-empty-only vs
 * overwrite) lives in `@/lib/desktop-write-bridge`; this component only wires the live repository
 * and registers/unregisters the hooks. Web/desktop only; a no-op on native (renders null).
 */
const repo: WriteRepo = {
  getPerson: (id) => getPerson(id) as Promise<PersonFieldState | undefined>,
  createManualPerson,
  setContactDetail,
  setMailingAddress,
  setBirthday,
  setNote,
};

type CreateBridge = (input: CreateFriendInput) => Promise<CreateFriendResult | WriteError>;
type UpdateBridge = (input: UpdateFriendInput) => Promise<UpdateFriendResult | WriteError>;

function toError(err: unknown): WriteError {
  return { ok: false, error: err instanceof Error ? err.message : String(err) };
}

export function DesktopWriteBridge() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarCreateFriend?: CreateBridge;
      __dunbarUpdateFriend?: UpdateBridge;
    };
    w.__dunbarCreateFriend = async (input) => {
      try {
        return await createFriend(input, repo);
      } catch (err) {
        return toError(err);
      }
    };
    w.__dunbarUpdateFriend = async (input) => {
      try {
        return await updateFriend(input, repo);
      } catch (err) {
        return toError(err);
      }
    };
    return () => {
      delete w.__dunbarCreateFriend;
      delete w.__dunbarUpdateFriend;
    };
  }, []);

  return null;
}
