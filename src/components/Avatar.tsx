import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { avatarTint } from '@/data/mock';

type Props = {
  id: string;
  initials: string;
  size?: number;
  /** local uri of the contact's photo; falls back to initials if missing/broken */
  photoUri?: string;
};

export function Avatar({ id, initials, size = 46, photoUri }: Props) {
  const { tint, ink } = avatarTint(id);
  const [failed, setFailed] = useState(false);
  const dimensions = { width: size, height: size, borderRadius: size / 2 };

  if (photoUri && !failed) {
    return (
      <Image
        source={{ uri: photoUri }}
        style={[styles.base, dimensions, { backgroundColor: tint }]}
        onError={() => setFailed(true)}
        accessibilityIgnoresInvertColors
      />
    );
  }

  return (
    <View style={[styles.base, dimensions, { backgroundColor: tint }]}>
      <Text style={[styles.initials, { color: ink, fontSize: size * 0.34 }]}>{initials}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    fontWeight: '600',
  },
});
