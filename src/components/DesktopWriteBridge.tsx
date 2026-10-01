import { useEffect } from 'react';
import { Platform } from 'react-native';

import {
  addRelationship,
  addTags,
  addTouchpoint,
  applyContactPhotoUpdate,
  createManualPerson,
  getPerson,
  groupPeopleAs,
  linkRelationship,
  linkedRelationshipExists,
  markInfoFieldsUpdated,
  mergePeopleWithUndo,
  setBirthday,
  setContactDetail,
  setLinkedinUrl,
  setMailingAddress,
  setNote,
} from '@/data/repository';
import type { Channel } from '@/data/types';
import {
  addRelationships,
  createFriend,
  updateFriend,
  type AddRelationshipsInput,
  type AddRelationshipsResult,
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
  setLinkedinUrl,
  setBirthday,
  setNote,
  // The repository returns the newly-added row (or null when the identical relationship was already
  // present); the bridge only needs the boolean added/skipped signal.
  addRelationship: async (id, input) => (await addRelationship(id, input)) !== null,
  // linkRelationship is idempotent and returns a row whether or not it wrote one, so "already
  // linked" is read BEFORE the call; a null row back means the repository refused the pair.
  linkRelationship: async (personId, relatedPersonId, relationship) => {
    const already = linkedRelationshipExists(personId, relatedPersonId, relationship);
    const row = await linkRelationship(personId, relatedPersonId, relationship);
    if (!row) return 'refused';
    return already ? 'skipped' : 'applied';
  },
  // The repository returns the tags it newly added (skipped duplicates omitted); the bridge only
  // needs the count so it can report an applied/skipped outcome.
  addTags: async (id, tags, source) => (await addTags(id, tags, source)).length,
  // Surfacing + "Updated" pill stamps for a change that isn't a people-row field — currently a
  // discovered family relationship. The bridge decides WHEN (only after a row was really written); the
  // repository owns the placement policy, exactly as it does for an applied info answer.
  markInfoFieldsUpdated,
};

type CreateBridge = (input: CreateFriendInput) => Promise<CreateFriendResult | WriteError>;
type UpdateBridge = (input: UpdateFriendInput) => Promise<UpdateFriendResult | WriteError>;
type AddRelationshipsBridge = (
  input: AddRelationshipsInput,
) => Promise<AddRelationshipsResult | WriteError>;
type ApplyContactPhotoInput = { id: string; photo: string };
type ApplyContactPhotoResult = { ok: true; applied: boolean };
type ApplyContactPhotoBridge = (
  input: ApplyContactPhotoInput,
) => Promise<ApplyContactPhotoResult | WriteError>;
type MergePeopleInput = { ids: string[] };
type MergePeopleResult = { ok: true; survivorId: string };
type MergePeopleBridge = (input: MergePeopleInput) => Promise<MergePeopleResult | WriteError>;
type GroupPeopleInput = { name: string; personIds: string[] };
type GroupPeopleResult = { ok: true; groupId: string; name: string; added: number; memberCount: number };
type GroupPeopleBridge = (input: GroupPeopleInput) => Promise<GroupPeopleResult | WriteError>;
type AddTouchpointsInput = { ids: string[]; channel?: Channel };
type AddTouchpointsResult = { ok: true; logged: number };
type AddTouchpointsBridge = (input: AddTouchpointsInput) => Promise<AddTouchpointsResult | WriteError>;

function toError(err: unknown): WriteError {
  return { ok: false, error: err instanceof Error ? err.message : String(err) };
}

export function DesktopWriteBridge() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarCreateFriend?: CreateBridge;
      __dunbarUpdateFriend?: UpdateBridge;
      __dunbarAddRelationships?: AddRelationshipsBridge;
      __dunbarApplyContactPhoto?: ApplyContactPhotoBridge;
      __dunbarMergePeople?: MergePeopleBridge;
      __dunbarGroupPeopleAs?: GroupPeopleBridge;
      __dunbarAddTouchpoints?: AddTouchpointsBridge;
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
    w.__dunbarAddRelationships = async (input) => {
      try {
        return await addRelationships(input, repo);
      } catch (err) {
        return toError(err);
      }
    };
    // CAPABILITY A: a contact photo/poster change detected by the desktop self-update poll. Writes the
    // new avatar AND stamps info_updated_at (the repository owns the fill/stamp policy), surfacing the
    // friend in "New and Updated". `applied` is false when the photo was already current (idempotent).
    w.__dunbarApplyContactPhoto = async (input) => {
      try {
        const applied = await applyContactPhotoUpdate(input?.id, input?.photo);
        return { ok: true, applied };
      } catch (err) {
        return toError(err);
      }
    };
    // CAPABILITY B: accept a desktop Assistant merge/update SUGGESTION — fold a freshly-imported "New
    // Friends" intake contact into the existing saved contact it duplicates. Delegates to the app's
    // proven `mergePeopleWithUndo`, whose `mergeRank` keeps the stronger (existing, photo'd, real-circle)
    // row as survivor and absorbs the intake row — so the caller passes `[matchId, intakeId]` and gets
    // the survivor back. Full undo is captured inside the repository as with any manual merge.
    w.__dunbarMergePeople = async (input) => {
      try {
        const ids = Array.isArray(input?.ids) ? input.ids : [];
        const res = await mergePeopleWithUndo(ids);
        if (!res) return { ok: false, error: 'nothing to merge (need two distinct people)' };
        return { ok: true, survivorId: res.survivorId };
      } catch (err) {
        return toError(err);
      }
    };
    // AGENT CHAT: create (or add to) a named GROUP circle — the "make a circle of everyone in
    // Vancouver" ask. Delegates to the SAME `groupPeopleAs` the Where "Group all as <place>" button
    // uses, so it only inserts a group + membership rows and never touches anyone's closeness ring.
    // Idempotent: `added` is how many were NEW this call, `memberCount` the group's resulting size.
    w.__dunbarGroupPeopleAs = async (input) => {
      try {
        const name = typeof input?.name === 'string' ? input.name : '';
        const ids = Array.isArray(input?.personIds) ? input.personIds.filter((x) => typeof x === 'string') : [];
        const res = await groupPeopleAs(name, ids);
        if (!res) return { ok: false, error: 'could not create the circle (a name and at least one person are required)' };
        return {
          ok: true,
          groupId: res.group.id,
          name: res.group.name,
          added: res.added.length,
          memberCount: ids.length,
        };
      } catch (err) {
        return toError(err);
      }
    };
    // AGENT CHAT: after a circle TEXT broadcast (sent by main via macOS Messages), log a reach-out
    // touchpoint on each recipient so rhythm/last-contact update — mirroring the app's own Message-all,
    // which calls addTouchpoint per successful send. The SEND itself never happens here.
    w.__dunbarAddTouchpoints = async (input) => {
      try {
        const ids = Array.isArray(input?.ids) ? input.ids.filter((x) => typeof x === 'string') : [];
        const channel: Channel = input?.channel ?? 'text';
        let logged = 0;
        for (const id of ids) {
          await addTouchpoint(id, channel);
          logged += 1;
        }
        return { ok: true, logged };
      } catch (err) {
        return toError(err);
      }
    };
    return () => {
      delete w.__dunbarCreateFriend;
      delete w.__dunbarUpdateFriend;
      delete w.__dunbarAddRelationships;
      delete w.__dunbarApplyContactPhoto;
      delete w.__dunbarMergePeople;
      delete w.__dunbarGroupPeopleAs;
      delete w.__dunbarAddTouchpoints;
    };
  }, []);

  return null;
}
