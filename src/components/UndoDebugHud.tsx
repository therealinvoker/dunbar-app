import { memo, useSyncExternalStore } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import {
  UNDO_DEBUG,
  getUndoDebugCounters,
  getUndoDebugEvents,
  getVersion,
  subscribe,
} from '@/lib/undo-debug';

/**
 * TEMPORARY global diagnostic overlay for the Circles swipe-move "Undo" bug.
 *
 * Rendered ONCE from the root layout so it floats over EVERY screen (not just
 * Circles). Reads the single shared buffer in `@/lib/undo-debug`, into which the
 * data layer (repository writes) and the UI (`circles.tsx` signals + the root
 * touch counter) both write. `pointerEvents="none"` so it can NEVER eat the very
 * touches it measures. Renders nothing when `UNDO_DEBUG` is off.
 *
 * Header counters:
 *   sc / scq / rfc — repository writes (setCircle / setCircleQuiet / removeFromCircle)
 *   cmt            — onMoveCommit entered
 *   taps           — the undo handler actually ran
 *   touch          — touchStart on the real PendingMoveRow strip
 *   mnt            — PendingMoveRow mounted
 *   rvl            — touchStart on a decorative reveal-band "Undo"
 *   rt             — passive touchStart reaching the React root
 */
export const UndoDebugHud = memo(function UndoDebugHud() {
  // React Compiler opt-out (`experiments.reactCompiler: true` in app.json). This
  // component's data comes from a mutable module-level store whose reads aren't a
  // tracked reactive input, so the compiler would memoize them and freeze the HUD
  // at 0. `babel-plugin-react-compiler@1.0.0` honors this directive per-function.
  'use no memo';
  // Live subscription to the shared diagnostic store. The version bumps on every
  // `emit()`, forcing a re-render; the counter/event reads happen AFTER it (and
  // return fresh copies) so their values are always the current snapshot.
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  if (!UNDO_DEBUG) return null;
  const c = getUndoDebugCounters();
  const events = getUndoDebugEvents();
  return (
    <View pointerEvents="none" style={styles.wrap} testID={`undo-hud-v${version}`}>
      <Text style={styles.head}>
        UNDO DBG  sc:{c.setCircle} scq:{c.setCircleQuiet} rfc:{c.removeFromCircle}
      </Text>
      <Text style={styles.head}>
        {'          '}cmt:{c.commits} taps:{c.taps} touch:{c.touches} mnt:{c.rowMounts} rvl:
        {c.revealTouches} rt:{c.rootTouches}
      </Text>
      {events.length === 0 ? (
        <Text style={styles.line}>swipe a card → tap Undo…</Text>
      ) : (
        events.map((e, i) => {
          const prev = i > 0 ? events[i - 1]!.at : e.at;
          const delta = e.at - prev;
          return (
            <Text key={`${e.at}:${i}`} style={styles.line} numberOfLines={1}>
              {`+${String(delta).padStart(4, ' ')}ms ${e.line}`}
            </Text>
          );
        })
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    maxWidth: 320,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.72)',
    zIndex: 9999,
  },
  head: {
    color: '#7CFC7C',
    fontSize: 10,
    lineHeight: 14,
    marginBottom: 2,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  line: {
    color: '#EAEAEA',
    fontSize: 10,
    lineHeight: 13,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});
