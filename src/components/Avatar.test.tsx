/// <reference types="jest" />
import { Image, StyleSheet, Text, View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { avatarTint } from '@/data/mock';
import { BrightAvatarTints, BrightDarkColors } from '@/constants/theme';
import { setThemePref } from '@/hooks/use-theme';

import { Avatar, normalizePhotoUri } from './Avatar';

// Avatar now reads theme-aware tints via `use-theme`, which transitively pulls
// in the SQLite-backed circle registry; stub the db to the no-db path so these
// tests don't need a native binding. (`jest.mock` is hoisted above the imports
// by babel, so ordering here is cosmetic.)
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Pin the document directory the stored `contact-avatars/<file>` reference is
// resolved against, so these assertions don't depend on the platform mock.
jest.mock('expo-file-system', () => ({ Paths: { document: { uri: 'file:///documents/' } } }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

describe('Avatar', () => {
  it('should render an <Image> for a stored contact-avatars reference', () => {
    const tree = render(<Avatar id="p1" initials="JD" photoUri="contact-avatars/p1.png" />);

    const images = tree.root.findAllByType(Image);

    expect(images[0]?.props.source).toEqual({ uri: 'file:///documents/contact-avatars/p1.png' });
    expect(images).toHaveLength(1);
  });

  it('should render an <Image> for a bare absolute path (normalized to file://)', () => {
    const tree = render(
      <Avatar id="p1" initials="JD" photoUri="/var/mobile/Contacts/thumb.png" />,
    );

    const images = tree.root.findAllByType(Image);

    expect(images).toHaveLength(1);
  });

  it('should render initials and no <Image> for a remote http(s) photo uri', () => {
    const tree = render(<Avatar id="p1" initials="JD" photoUri="https://cdn.example/a.png" />);

    const images = tree.root.findAllByType(Image);
    const json = JSON.stringify(tree.toJSON());

    expect(images).toHaveLength(0);
    expect(json).toContain('JD');
  });

  it('should render initials when no photo uri is provided', () => {
    const tree = render(<Avatar id="p1" initials="JD" />);

    const images = tree.root.findAllByType(Image);

    expect(images).toHaveLength(0);
  });
});

describe('Avatar dark-mode initials', () => {
  afterEach(() => {
    // Reset the module-level theme store so other suites see the default.
    act(() => setThemePref('system'));
  });

  it('should keep the pastel fill + colored ink initials in light mode', () => {
    act(() => setThemePref('light'));
    const expected = avatarTint('p1', BrightAvatarTints);

    const tree = render(<Avatar id="p1" initials="JD" />);
    const view = tree.root.findByType(View);
    const text = tree.root.findByType(Text);
    const viewStyle = StyleSheet.flatten(view.props.style) as { backgroundColor?: string };
    const textStyle = StyleSheet.flatten(text.props.style) as { color?: string };

    expect(viewStyle.backgroundColor).toBe(expected.tint);
    expect(textStyle.color).toBe(expected.ink);
  });

  it('should invert to a dark elevated fill with the identity tint as the initials in dark mode', () => {
    act(() => setThemePref('dark'));
    const expected = avatarTint('p1', BrightAvatarTints);

    const tree = render(<Avatar id="p1" initials="JD" />);
    const view = tree.root.findByType(View);
    const text = tree.root.findByType(Text);
    const viewStyle = StyleSheet.flatten(view.props.style) as { backgroundColor?: string };
    const textStyle = StyleSheet.flatten(text.props.style) as { color?: string };

    expect(viewStyle.backgroundColor).toBe(BrightDarkColors.surfaceAlt);
    expect(textStyle.color).toBe(expected.tint);
  });
});

describe('normalizePhotoUri', () => {
  it('should return undefined for an empty uri', () => {
    const normalized = normalizePhotoUri(undefined);

    expect(normalized).toBeUndefined();
  });

  it('should prefix a bare absolute path with file://', () => {
    const normalized = normalizePhotoUri(
      '/var/mobile/Containers/Data/Application/ABC/Library/Caches/Contacts/x.png',
    );

    expect(normalized).toBe(
      'file:///var/mobile/Containers/Data/Application/ABC/Library/Caches/Contacts/x.png',
    );
  });

  it('should leave already-schemed uris untouched', () => {
    const data = normalizePhotoUri('data:image/png;base64,QUJD');
    const https = normalizePhotoUri('https://cdn.example/a.png');

    expect(data).toBe('data:image/png;base64,QUJD');
    expect(https).toBe('https://cdn.example/a.png');
  });

  // A row written before avatars were stored relatively — or synced from a
  // phone whose container UUID differs from this one — still has to render.
  it('should rebase a legacy absolute avatar path onto the current document dir', () => {
    const normalized = normalizePhotoUri(
      'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/contact-avatars/p1.png',
    );

    expect(normalized).toBe('file:///documents/contact-avatars/p1.png');
  });
});
