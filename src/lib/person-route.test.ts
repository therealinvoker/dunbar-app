/// <reference types="jest" />
import { personDetailHref } from './person-route';

describe('personDetailHref', () => {
  it('stays on the transparent overlay route when tapped from within an overlay', () => {
    // The reported bug: tapping a linked family member (e.g. Michelle) inside Jon's `/person-overlay`
    // drawer pushed the opaque `/person/<id>` route, so the desktop shell lowered the drawer and
    // "nothing happened". From an overlay we must stay on `/person-overlay/<id>` so it fronts.
    expect(personDetailHref('p_michelle', '/person-overlay/p_jon')).toBe('/person-overlay/p_michelle');
  });

  it('uses the normal person route everywhere else (mobile / in-app opaque page)', () => {
    expect(personDetailHref('p_michelle', '/person/p_jon')).toBe('/person/p_michelle');
    expect(personDetailHref('p_michelle', '/(tabs)/circles')).toBe('/person/p_michelle');
    expect(personDetailHref('p_michelle', null)).toBe('/person/p_michelle');
    expect(personDetailHref('p_michelle', undefined)).toBe('/person/p_michelle');
  });

  it('preserves ids with special characters verbatim (contact/imp ids)', () => {
    expect(personDetailHref('contact_ABC:ABPerson', '/person/p_jon')).toBe(
      '/person/contact_ABC:ABPerson',
    );
    expect(personDetailHref('imp_+16047241500', '/person-overlay/p_jon')).toBe(
      '/person-overlay/imp_+16047241500',
    );
  });
});
