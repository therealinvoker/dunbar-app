import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useCallback } from 'react';

import {
  type AttachmentAsset,
  prepareMediaAttachment,
  resolveAttachmentNaming,
} from '@/lib/attachment';

/**
 * The picking half of the shared attachment field: turns a library photo/video
 * pick or an audio file pick into a send-ready {@link AttachmentAsset} and hands
 * it back through `onChange`. Kept separate from the presentational component so
 * the copy-into-document-dir + naming-fallback logic lives in one place instead
 * of being duplicated across the two composers (where it had already drifted).
 *
 * Both handlers copy the picked file into the persistent document dir so the
 * native SMS/Mail composer can still read it at send time; if the copy fails
 * (e.g. web has no real fs) they fall back to the raw picker uri with a
 * consistent mime/filename so the attachment is still well-formed.
 */
export function useMediaAttachment(onChange: (next: AttachmentAsset | null) => void) {
  const pickMedia = useCallback(async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      // One attachment slot, either type — the library shows photos and videos
      // together so it stays a single "Add photo or video" tap.
      mediaTypes: ['images', 'videos'],
      // Only affects still images; videos are exported at the device default.
      quality: 0.8,
    }).catch(() => null);
    if (!res || res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    const picked = {
      uri: a.uri,
      mimeType: a.mimeType,
      fileName: a.fileName,
      // Only a HINT for the fallback mime — a real picker mime always wins, so a
      // type-less video pick can't silently become image/jpeg.
      kind: a.type === 'video' ? ('video' as const) : ('image' as const),
    };
    const prepared = await prepareMediaAttachment(picked).catch(() => null);
    if (prepared) {
      onChange({ ...prepared, size: prepared.size ?? a.fileSize, displayName: a.fileName });
    } else {
      const { mimeType, filename, kind } = resolveAttachmentNaming(picked);
      onChange({ uri: a.uri, mimeType, filename, kind, size: a.fileSize, displayName: a.fileName });
    }
  }, [onChange]);

  const pickAudio = useCallback(async () => {
    // Pick an EXISTING audio file (no recording — there is no expo-av/expo-audio
    // and we won't pull in a native recording dependency). Gated to iOS by the
    // caller because audio only survives the Apple composers there.
    const res = await DocumentPicker.getDocumentAsync({
      type: 'audio/*',
      copyToCacheDirectory: true,
      multiple: false,
    }).catch(() => null);
    if (!res || res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    const picked = { uri: a.uri, mimeType: a.mimeType, fileName: a.name, kind: 'audio' as const };
    const prepared = await prepareMediaAttachment(picked).catch(() => null);
    if (prepared) {
      onChange({ ...prepared, size: prepared.size ?? a.size ?? undefined, displayName: a.name });
    } else {
      const { mimeType, filename, kind } = resolveAttachmentNaming(picked);
      onChange({ uri: a.uri, mimeType, filename, kind, size: a.size ?? undefined, displayName: a.name });
    }
  }, [onChange]);

  return { pickMedia, pickAudio };
}
