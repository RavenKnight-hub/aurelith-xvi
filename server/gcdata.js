'use strict';
// Static Grand Company data shared by the SQLite and Postgres modules.
// No database access lives here.

const COMPANIES = [
  {
    key: 'tidewatch', name: 'Tidewatch Concord', city: 'Saltreach',
    motto: 'The sea keeps no secrets from us.',
    bonus: 'Crowns from monsters +5%', effect: 'gold',
    mount: 'mount_7', mountName: 'Storm-Eye Whistle',
  },
  {
    key: 'ashfall', name: 'Ashfall Legion', city: 'Emberhall',
    motto: 'We are the wall the fire breaks on.',
    bonus: 'Battle experience +5%', effect: 'exp',
    mount: 'mount_5', mountName: 'Cinder Titan Whistle',
  },
  {
    key: 'thornwood', name: 'Thornwood Wardens', city: 'Thornhollow',
    motto: 'The forest remembers every oath.',
    bonus: 'Potion healing +15%', effect: 'heal',
    mount: 'mount_2', mountName: 'Elder Treant Whistle',
  },
];
const BY_KEY = Object.fromEntries(COMPANIES.map((c) => [c.key, c]));

const RANKS = [
  'Recruit', 'Outrider', 'Scout', 'Sentry', 'Sergeant', 'Senior Sergeant',
  'Watch Sergeant', 'Banner Sergeant', 'Lieutenant', 'First Lieutenant', 'Captain', 'Commander',
];

module.exports = { COMPANIES, BY_KEY, RANKS };
