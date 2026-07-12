/// <reference types="jest" />
import { Image } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { Avatar, normalizePhotoUri } from './Avatar';

// Avatar now reads theme-aware tints via `use-theme`, which transitively pulls
// in the SQLite-backed circle registry; stub the db to the no-db path so these
// tests don't need a native binding. (`jest.mock` is hoisted above the imports
// by babel, so ordering here is cosmetic.)
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

describe('Avatar', () => {
  it('should render an <Image> for a local file:// photo uri', () => {
    const tree = render(
      <Avatar id="p1" initials="JD" photoUri="file:///Documents/contact-avatars/p1.png" />,
    );

    const images = tree.root.findAllByType(Image);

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
    const file = normalizePhotoUri('file:///Documents/contact-avatars/p1.png');
    const data = normalizePhotoUri('data:image/png;base64,QUJD');
    const https = normalizePhotoUri('https://cdn.example/a.png');

    expect(file).toBe('file:///Documents/contact-avatars/p1.png');
    expect(data).toBe('data:image/png;base64,QUJD');
    expect(https).toBe('https://cdn.example/a.png');
  });
});
