/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import {
  COMPACT_SHOW_CLASS,
  collapseCompactAttribution,
} from './mapAttribution';

/**
 * Build a stand-in for MapLibre's compact attribution container in its default
 * (expanded) on-load state: a `<details open>` with the compact + compact-show
 * classes and an inner text node holding the © line. We assert on the classes
 * (which are what MapLibre's own CSS uses to show/hide the inner text), so we
 * don't need a real map — impractical in jsdom, which has no WebGL.
 */
function buildExpandedAttribution(): HTMLDetailsElement {
  const host = document.createElement('div');
  const details = document.createElement('details');
  details.className = `maplibregl-ctrl maplibregl-ctrl-attrib maplibregl-compact ${COMPACT_SHOW_CLASS}`;
  details.setAttribute('open', '');
  const summary = document.createElement('summary');
  summary.className = 'maplibregl-ctrl-attrib-button';
  const inner = document.createElement('div');
  inner.className = 'maplibregl-ctrl-attrib-inner';
  inner.textContent = '© CARTO, © OpenStreetMap contributors';
  details.append(summary, inner);
  host.append(details);
  document.body.append(host);
  return details;
}

describe('collapseCompactAttribution', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('should collapse the expanded compact attribution to just the ⓘ (remove the show class)', () => {
    const details = buildExpandedAttribution();

    const collapsed = collapseCompactAttribution(document);

    expect(collapsed).toBe(true);
    expect(details.classList.contains(COMPACT_SHOW_CLASS)).toBe(false);
  });

  it('should keep the full attribution text in the DOM (license compliance — not removed)', () => {
    const details = buildExpandedAttribution();

    collapseCompactAttribution(document);

    const inner = details.querySelector('.maplibregl-ctrl-attrib-inner');

    expect(inner?.textContent).toContain('OpenStreetMap');
  });

  it('should keep the <details open> attribute so the ⓘ re-expands in a single click', () => {
    const details = buildExpandedAttribution();

    collapseCompactAttribution(document);

    const isOpen = details.hasAttribute('open');

    expect(isOpen).toBe(true);
  });

  it('should be idempotent — a second call is a no-op once already collapsed', () => {
    buildExpandedAttribution();

    const firstCall = collapseCompactAttribution(document);
    const secondCall = collapseCompactAttribution(document);

    expect(firstCall).toBe(true);
    expect(secondCall).toBe(false);
  });

  it('should no-op when the compact attribution control is not present yet', () => {
    const collapsed = collapseCompactAttribution(document);

    expect(collapsed).toBe(false);
  });

  it('should no-op safely when passed a null root', () => {
    const collapsed = collapseCompactAttribution(null);

    expect(collapsed).toBe(false);
  });
});
