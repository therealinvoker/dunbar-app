import { StyleSheet, Text, View } from 'react-native';

import { avatarTint } from '@/data/mock';

type Props = {
  id: string;
  initials: string;
  size?: number;
};

export function Avatar({ id, initials, size = 46 }: Props) {
  const { tint, ink } = avatarTint(id);
  return (
    <View
      style={[
        styles.base,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: tint },
      ]}>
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
