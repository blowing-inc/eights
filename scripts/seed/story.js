// Scripted dev seed story — content only, no Supabase or game-logic imports.
// Every ID and room code is fixed so re-runs can detect existing seed data.

export const TEST_PIN = '12345'

export const PLAYERS = [
  { key: 'maya', username: 'maya', name: 'maya', superHost: true },
  { key: 'devon', username: 'devon', name: 'devon', superHost: false },
  { key: 'priya', username: 'priya', name: 'priya', superHost: false },
  { key: 'theo', name: 'Theo', isGuest: true },
]

export const ARENAS = [
  {
    id: 'seed-arena-dmv',
    name: 'DMV Waiting Room #4',
    bio: 'Fluorescent lighting hums at a frequency tuned to dissolve ambition. Plastic chairs bolted in defiance of comfort.',
    rules: 'No running. Ticket numbers are called out of order to keep everyone humble.',
    owner: 'maya',
    tags: ['civic', 'indoors'],
    pools: ['standard'],
  },
  {
    id: 'seed-arena-ikea',
    name: 'Self-Assembly Labyrinth',
    bio: 'One-way arrows wind past three hundred lamps named after Swedish towns. Somewhere past the wardrobes, a cafeteria waits.',
    rules: 'Weapons must be assembled with a single Allen wrench before the bell.',
    owner: 'maya',
    tags: ['retail', 'absurd'],
    pools: ['wacky'],
  },
  {
    id: 'seed-arena-ferry',
    name: 'The 6:15 AM Commuter Ferry',
    bio: 'Wind-whipped deck, lukewarm drip coffee, and seagulls that have already accepted they own the upper railing.',
    rules: 'Ring-out lands you on the lower car deck beside a suspiciously parked Subaru.',
    owner: 'maya',
    tags: ['waterfront', 'civic'],
    pools: ['standard', 'league'],
  },
  {
    id: 'seed-arena-stash-laundromat',
    name: '24-Hour Spin Cycle',
    bio: 'One flickering sign, two magazines from 2011, and a dryer that steals exactly one sock per visit.',
    rules: 'Quarters only. Fold before you swing.',
    owner: 'maya',
    tags: ['indoors', 'late-night'],
    stashed: true,
  },
]

export const PLAYLIST = {
  name: 'The Civic Circuit',
  owner: 'maya',
  tags: ['civic', 'absurd'],
  arenaIds: ['seed-arena-dmv', 'seed-arena-ikea', 'seed-arena-ferry'],
}

export const GROUPS = [
  {
    id: 'seed-group-municipal',
    name: 'Municipal Hazards',
    description: 'Creatures and bureaucrats encountered between the curb and the counter.',
    owner: 'maya',
    tags: ['civic', 'menace'],
    status: 'published',
    // Populated once SER1 draft combatants exist; evolved/merged descendants inherit membership.
    combatantIds: ['seed-c-reginald', 'seed-c-pigeon', 'seed-c-goose', 'seed-stash-parking'],
  },
  {
    id: 'seed-group-stash-appliances',
    name: 'Vindictive Appliances',
    description: 'Household hardware that remembers when you skipped the manual.',
    owner: 'maya',
    tags: ['domestic', 'cursed'],
    status: 'stashed',
    combatantIds: ['seed-stash-fax'],
  },
]

export const STASHED_COMBATANTS = [
  {
    id: 'seed-stash-fax',
    name: 'The Last Working Fax Machine',
    bio: 'Refuses to die out of pure spite. Communicates exclusively in high-pitched screams and thermal curls.',
    owner: 'maya',
    tags: ['office', 'relic'],
    groupIds: ['seed-group-stash-appliances'],
  },
  {
    id: 'seed-stash-roomba',
    name: 'Roomba With A Butter Knife',
    bio: 'Navigates by bumping gently into the shins of empires. Still gets stuck under the couch.',
    owner: 'priya',
    tags: ['domestic', 'menace'],
    groupIds: [],
  },
  {
    id: 'seed-stash-parking',
    name: 'Expired Meter Inspector',
    bio: 'Materializes from a nearby bush twelve seconds before your grace period ends.',
    owner: 'devon',
    tags: ['civic'],
    groupIds: [],
  },
]

export const SERIES = {
  host: 'maya',
  players: ['maya', 'devon', 'priya'],
  settings: {
    rosterSize: 3,
    isPublic: false,
    spectatorsAllowed: true,
    anonymousCombatants: false,
    blindVoting: false,
    biosRequired: true,
    allowEvolutions: true,
    allowDraws: true,
    allowMerges: true,
    arenaMode: 'playlist',
    arenaEvolutionEnabled: false,
  },
  game1: {
    code: 'SER1',
    drafts: {
      maya: [
        {
          id: 'seed-c-reginald',
          name: 'Sir Reginald, Parking Enforcement',
          bio: 'Wears a reflective vest like plate armor. Has never once accepted "I was just running in for a second."',
        },
        {
          id: 'seed-c-chair',
          name: 'A Folding Chair With A Grudge',
          bio: 'Unfolded at every family reunion since 2004. Pinches fingers with quiet precision.',
        },
        {
          id: 'seed-c-hoa',
          name: 'The HOA Newsletter',
          bio: 'Four double-sided pages of passive-aggressive Comic Sans and one suspiciously measured lawn photo.',
        },
      ],
      devon: [
        {
          id: 'seed-c-pigeon',
          name: 'Pigeon With A Half-Eaten Pretzel',
          bio: 'Refuses to step aside for buses. Guards the salted crust like a dragon with hollow bones.',
        },
        {
          id: 'seed-c-tupperware',
          name: 'Unclaimed Tupperware From 2019',
          bio: 'Nobody knows whose lid it belongs to. Nobody is brave enough to open it in the break room.',
        },
        {
          id: 'seed-c-goose',
          name: 'A Goose With A Clipboard',
          bio: 'Conducts unannounced compliance audits along the waterfront. Findings are always "honk."',
        },
      ],
      priya: [
        {
          id: 'seed-c-checkout',
          name: 'The Self-Checkout Voice',
          bio: 'Insists there is an unexpected item in the bagging area even when your hands are completely empty.',
        },
        {
          id: 'seed-c-mittens',
          name: 'Wet Wool Mittens',
          bio: 'Heavy, damp, and faintly smelling of radiator heat. Impossible to put back on.',
        },
        {
          id: 'seed-c-squirrel',
          name: 'Squirrel Who Found An Espresso',
          bio: 'Vibrating slightly at the edge of the sidewalk. Believes it can fight God and maybe a hatchback.',
        },
      ],
    },
    rounds: [
      {
        // Round 1: Civil War (Municipal Hazards) — Reginald wins and evolves.
        picks: { maya: 'seed-c-reginald', devon: 'seed-c-pigeon', priya: 'seed-c-reginald' },
        reactions: [
          { by: 'devon', target: 'seed-c-reginald', emoji: 'heart' },
          { by: 'priya', target: 'seed-c-checkout', emoji: 'cry' },
          { by: 'maya', target: 'seed-c-pigeon', emoji: 'heart' },
        ],
        chat: [
          { by: 'devon', text: 'Two Municipal Hazards in round one. This is a turf war.' },
          { by: 'priya', text: 'The checkout machine is trying to escalate to a supervisor.' },
        ],
        outcome: {
          type: 'evolution',
          winnerId: 'seed-c-reginald',
          author: 'maya',
          variant: {
            id: 'seed-evo-reginald',
            name: 'Reginald the Tow-Truck Baron',
            bio: 'Graduated from chalk marks to heavy hydraulics. Still takes the DMV number dispenser personally.',
          },
        },
      },
      {
        // Round 2: Partial draw (no_advance) — Chair and Tupperware tie; Mittens loses.
        picks: { maya: 'seed-c-chair', devon: 'seed-c-tupperware', priya: 'seed-c-mittens' },
        reactions: [
          { by: 'maya', target: 'seed-c-tupperware', emoji: 'angry' },
          { by: 'priya', target: 'seed-c-tupperware', emoji: 'heart' },
        ],
        chat: [
          { by: 'devon', text: 'Neither of us wants to touch that container long enough to win.' },
        ],
        outcome: {
          type: 'draw',
          combatantIds: ['seed-c-chair', 'seed-c-tupperware'],
          drawOutcome: 'no_advance',
        },
      },
      {
        // Round 3: Goose sweeps reactions and wins clean, entering SER2 undefeated.
        picks: { maya: 'seed-c-goose', devon: 'seed-c-goose', priya: 'seed-c-goose' },
        reactions: [
          { by: 'maya', target: 'seed-c-goose', emoji: 'heart' },
          { by: 'devon', target: 'seed-c-goose', emoji: 'heart' },
          { by: 'priya', target: 'seed-c-goose', emoji: 'heart' },
        ],
        chat: [
          { by: 'maya', text: 'Unanimous. Nobody on this ferry wants beef with the clipboard.' },
        ],
        outcome: {
          type: 'win',
          winnerId: 'seed-c-goose',
        },
      },
    ],
    mvpBallot: {
      pool: 'winners',
      votes: [
        { by: 'maya', nomineeId: 'seed-c-goose' },
        { by: 'devon', nomineeId: 'seed-c-goose' },
        { by: 'priya', nomineeId: 'seed-c-reginald' },
      ],
    },
  },
  game2: {
    code: 'SER2',
    drafts: {
      maya: [
        // Slot 0: Returning evolved champion from SER1 R1 (Reginald -> Reginald the Tow-Truck Baron).
        {
          id: 'seed-evo-reginald',
          name: 'Reginald the Tow-Truck Baron',
          bio: 'Graduated from chalk marks to heavy hydraulics. Still takes the DMV number dispenser personally.',
          returning: true,
        },
        {
          id: 'seed-c-library',
          name: 'An Overdue Library Book',
          bio: 'Its late fees quietly compound in the dark. The librarian remembers your face.',
        },
        {
          id: 'seed-c-raccoons',
          name: 'Three Raccoons In A Trenchcoat',
          bio: 'Here to pay taxes, inspect your bins, and leave before anyone asks for ID.',
        },
      ],
      devon: [
        {
          id: 'seed-c-lasagna',
          name: 'Room-Temperature Lasagna',
          bio: 'Edges crisp enough to slice drywall; center mysteriously cold since noon.',
        },
        // Slot 1: Returning undefeated champion from SER1 R3.
        {
          id: 'seed-c-goose',
          name: 'A Goose With A Clipboard',
          bio: 'Conducts unannounced compliance audits along the waterfront. Findings are always "honk."',
          returning: true,
        },
        {
          id: 'seed-c-replyall',
          name: 'The Guy Who Replies-All',
          bio: 'Just wanted to echo what Linda said, plus add a quick question for 400 people.',
        },
      ],
      priya: [
        {
          id: 'seed-c-frame',
          name: 'A Slightly Crooked Picture Frame',
          bio: 'Always tilts two degrees left the moment you look away. Breaks strong wills quietly.',
        },
        {
          id: 'seed-c-breadcrumbs',
          name: 'Breadcrumbs On A Fishing Line',
          bio: 'An absurdly obvious snare laid across the lobby floor. It should not work. It does.',
          trapTarget: {
            targetId: 'seed-c-goose',
            targetName: 'A Goose With A Clipboard',
            targetOwnerName: 'devon',
          },
        },
        {
          id: 'seed-c-escalator',
          name: 'An Escalator That Became Stairs',
          bio: 'Temporarily convenient, permanently stubborn. Stops your stride dead on the top step.',
        },
      ],
    },
    rounds: [
      {
        // Round 1: Merge — Gen 1 Reginald + Gen 0 Lasagna -> Gen 2 Baron Lasagna of the Impound Lot.
        picks: { maya: 'seed-evo-reginald', devon: 'seed-c-lasagna', priya: 'seed-c-lasagna' },
        reactions: [
          { by: 'devon', target: 'seed-evo-reginald', emoji: 'heart' },
          { by: 'priya', target: 'seed-c-lasagna', emoji: 'heart' },
        ],
        chat: [
          { by: 'maya', text: 'He impounded the lasagna and now they share custody of the cab.' },
        ],
        outcome: {
          type: 'merge',
          fromIds: ['seed-evo-reginald', 'seed-c-lasagna'],
          primaryOwner: 'maya',
          author: 'maya',
          mergeNote: 'Neither yielded in the DMV lot, so the tow truck simply hauled the tray into legend.',
          variant: {
            id: 'seed-merge-baron-lasagna',
            name: 'Baron Lasagna of the Impound Lot',
            bio: 'Half hydraulic tow rig, half lukewarm casserole. Issues citations in marinara.',
          },
        },
      },
      {
        // Round 2: Trap springs — Breadcrumbs snaps the Goose's undefeated streak!
        picks: { maya: 'seed-c-breadcrumbs', devon: 'seed-c-goose', priya: 'seed-c-breadcrumbs' },
        reactions: [
          { by: 'devon', target: 'seed-c-goose', emoji: 'cry' },
          { by: 'maya', target: 'seed-c-breadcrumbs', emoji: 'heart' },
        ],
        chat: [
          { by: 'priya', text: 'I cannot believe the clipboard goose fell for literal breadcrumbs.' },
          { by: 'devon', text: 'He was inspecting the line for code violations! It was a setup!' },
        ],
        outcome: {
          type: 'win',
          winnerId: 'seed-c-breadcrumbs',
        },
      },
      {
        // Round 3: Raccoons take the finale.
        picks: { maya: 'seed-c-raccoons', devon: 'seed-c-replyall', priya: 'seed-c-raccoons' },
        reactions: [
          { by: 'priya', target: 'seed-c-raccoons', emoji: 'heart' },
          { by: 'devon', target: 'seed-c-replyall', emoji: 'angry' },
        ],
        chat: [
          { by: 'maya', text: 'Three raccoons, one coat, zero unanswered emails.' },
        ],
        outcome: {
          type: 'win',
          winnerId: 'seed-c-raccoons',
        },
      },
    ],
  },
}

export const CURATION = {
  by: 'maya',
  combatantTags: [
    { id: 'seed-c-goose', tags: ['civic', 'menace', 'legend'] },
    { id: 'seed-evo-reginald', tags: ['civic', 'vehicle'] },
    { id: 'seed-merge-baron-lasagna', tags: ['civic', 'culinary', 'merged'] },
    { id: 'seed-c-breadcrumbs', tags: ['trap', 'tactical'] },
  ],
  hallOfFame: [
    {
      id: 'seed-c-goose',
      note: 'Went undefeated through Game 1, swept MVP, and fell only to weaponized sourdough.',
    },
  ],
  arenaLikes: [
    { by: 'maya', arenaIds: ['seed-arena-dmv', 'seed-arena-ikea', 'seed-arena-ferry'] },
    { by: 'devon', arenaIds: ['seed-arena-dmv', 'seed-arena-ferry'] },
    { by: 'priya', arenaIds: ['seed-arena-ikea', 'seed-arena-ferry'] },
  ],
}

export const LIVE_GAME = {
  code: 'LIVE',
  host: 'maya',
  players: ['maya', 'devon', 'priya', 'theo'],
  arenaId: 'seed-arena-ferry',
  settings: {
    rosterSize: 3,
    isPublic: false,
    spectatorsAllowed: true,
    anonymousCombatants: false,
    blindVoting: false,
    biosRequired: false,
    allowEvolutions: true,
    allowDraws: true,
    allowMerges: true,
    arenaMode: 'single',
    arenaEvolutionEnabled: false,
  },
  drafts: {
    maya: [
      { id: 'seed-live-m1', name: 'Wet Umbrella On The Bus', bio: 'Drips precisely onto the shoe nearest the exit.' },
      { id: 'seed-live-m2', name: 'A Suspiciously Cheap Couch', bio: 'Listed as "pick up only." Has survived four apartments.' },
      { id: 'seed-live-m3', name: 'Slow Wi-Fi During A Call', bio: 'Freezes your face mid-blink with comic accuracy.' },
    ],
    devon: [
      { id: 'seed-live-d1', name: 'Half-Full Paint Can', bio: 'Lid fused shut since the last landlord painted over an outlet.' },
      { id: 'seed-live-d2', name: 'Seagull With A French Fry', bio: 'Fast, loud, and completely unburdened by regret.' },
      { id: 'seed-live-d3', name: 'The Wrong USB Cable', bio: 'Always takes three flips to fit a two-sided port.' },
    ],
    priya: [
      { id: 'seed-live-p1', name: 'Blinking Microwave Clock', bio: 'Has claimed it is 12:00 since Tuesday morning.' },
      { id: 'seed-live-p2', name: 'A Shopping Cart With One Bad Wheel', bio: 'Pulls fiercely toward the cereal aisle against your will.' },
      { id: 'seed-live-p3', name: 'Spare Allen Wrench #7', bio: 'No one remembers which piece of furniture it came from.' },
    ],
    theo: [
      { id: 'seed-live-t1', name: 'Unplugged Hotel Lamp', bio: 'Cord vanishes behind a headboard bolted to the wall.' },
      { id: 'seed-live-t2', name: 'Squeaky Turnstile', bio: 'Announces every commuter with a mournful brass shriek.' },
      { id: 'seed-live-t3', name: 'Last Slice Of Break-Room Pizza', bio: 'Cut into thirds twice so nobody feels guilty taking it.' },
    ],
  },
  completedRounds: [
    {
      picks: { maya: 'seed-live-t1', devon: 'seed-live-d1', priya: 'seed-live-t1', theo: 'seed-live-t1' },
      reactions: [{ by: 'maya', target: 'seed-live-t1', emoji: 'heart' }],
      chat: [{ by: 'theo', text: 'Guest seat already on the board!' }],
      outcome: { type: 'win', winnerId: 'seed-live-t1' },
    },
  ],
  openRound: {
    picks: { devon: 'seed-live-d2', theo: 'seed-live-p2' },
    reactions: [
      { by: 'devon', target: 'seed-live-d2', emoji: 'heart' },
      { by: 'theo', target: 'seed-live-p2', emoji: 'angry' },
    ],
    chat: [
      { by: 'devon', text: 'My money is on the seagull, bad wheel or not.' },
    ],
  },
}

export const OPEN_LOBBY = {
  code: 'OPEN',
  host: 'devon',
  players: ['devon', 'theo'],
  settings: {
    rosterSize: 3,
    isPublic: true,
    spectatorsAllowed: true,
    anonymousCombatants: false,
    blindVoting: false,
    biosRequired: false,
    allowEvolutions: true,
    allowDraws: true,
    allowMerges: true,
    arenaMode: 'none',
    arenaEvolutionEnabled: false,
  },
}

export const DRAFT_GAME = {
  code: 'DRFT',
  host: 'maya',
  players: ['maya', 'devon', 'priya'],
  settings: {
    rosterSize: 3,
    isPublic: false,
    spectatorsAllowed: true,
    anonymousCombatants: false,
    blindVoting: false,
    biosRequired: false,
    allowEvolutions: true,
    allowDraws: true,
    allowMerges: true,
    arenaMode: 'none',
    arenaEvolutionEnabled: false,
  },
  lockedDrafts: {
    maya: [
      { id: 'seed-drft-m1', name: 'Tangling Earbud Cord', bio: 'Enters a pocket straight. Exits as a maritime knot.' },
      { id: 'seed-drft-m2', name: 'Cold Brew In December', bio: 'Shivers quietly but refuses to order anything hot.' },
      { id: 'seed-drft-m3', name: 'The Chair That Squeaks', bio: 'Waits for the quietest moment of the meeting.' },
    ],
    devon: [
      { id: 'seed-drft-d1', name: 'A Stubborn Jar Of Pickles', bio: 'Has defeated two dish towels and a butter knife.' },
      { id: 'seed-drft-d2', name: 'Socks With Slightly Different Ribs', bio: 'Nobody else can tell. You can tell immediately.' },
      { id: 'seed-drft-d3', name: 'Three Expired Coupons', bio: 'Folded neatly just in case the cashier feels generous.' },
    ],
  },
}

export const STORY = {
  testPin: TEST_PIN,
  players: PLAYERS,
  arenas: ARENAS,
  playlist: PLAYLIST,
  groups: GROUPS,
  stashedCombatants: STASHED_COMBATANTS,
  series: SERIES,
  curation: CURATION,
  liveGame: LIVE_GAME,
  openLobby: OPEN_LOBBY,
  draftGame: DRAFT_GAME,
}
