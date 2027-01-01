export const LENS_VERSION = '2';
export const CHECKS_PER_LENS = 5;
export const STAR_BAR = 4;
export const MUST_CAP = 3;
export const SCRIPT_ANSWERED_CHECK = '4.5';

export interface LensCheck {
  id: string;
  text: string;
  must: boolean;
  scriptAnswered: boolean;
}

export interface Lens {
  number: number;
  name: string;
  neverNotApplicable: boolean;
  checks: readonly LensCheck[];
}

type CheckSpec = string | [text: string, flag: 'must' | 'script'];

function lens(number: number, name: string, specs: CheckSpec[], never = false): Lens {
  return {
    number,
    name,
    neverNotApplicable: never,
    checks: specs.map((spec, index) => {
      const [text, flag] = typeof spec === 'string' ? [spec, undefined] : spec;
      return {
        id: `${number}.${index + 1}`,
        text,
        must: flag === 'must',
        scriptAnswered: flag === 'script',
      };
    }),
  };
}

export const LENSES: readonly Lens[] = [
  lens(
    1,
    'Fits the request and past rulings',
    [
      ['It does what the request or acceptance criterion asks.', 'must'],
      ['It contradicts no project rule or frozen invariant.', 'must'],
      "It agrees with the owner's earlier answers on similar questions, or no similar one exists.",
      'It adds nothing the request did not ask for.',
      'It rests on no unproven assumption about users or usage. If it does, the assumption is written down and the answer is no.',
    ],
    true,
  ),
  lens(2, 'Scales', [
    'Work grows no faster than the data or users do.',
    'It has no single shared lock, file or queue that every request waits on.',
    'Every list, loop, retry or fan-out has a limit.',
    'It runs correctly with more than one process or session at once.',
    'The usual path is no slower than today.',
  ]),
  lens(3, 'Easy to maintain', [
    'It reuses what exists where a match exists.',
    'It follows a pattern already used in this codebase.',
    'It adds no second source of truth.',
    'A later change to this behaviour touches one module.',
    'It leaves no dead code, temporary switch or manual upkeep behind.',
  ]),
  lens(4, 'Cost for the business', [
    'It adds no paid service or licence, or the request asked for one.',
    'It needs no new infrastructure.',
    'Running cost per use is no higher than today.',
    'It needs no recurring manual work.',
    [
      'No other option that does the full job leaves less behind to look after. The script answers this one from the counts.',
      'script',
    ],
  ]),
  lens(5, 'Cost for users and agents', [
    'It adds no fee or paid account for the user.',
    'It adds no extra step or waiting time to the common task.',
    'It adds no model call or token use to the common path, or removes more than it adds.',
    'It needs no migration work from existing users.',
    'Any heavy work runs only when needed.',
  ]),
  lens(6, 'Easy to use, for business and users', [
    'It works with no setup.',
    "The words shown are plain and match the project's own terms.",
    'An error tells the person what to do next.',
    'It behaves like similar features already in the product.',
    'It works by keyboard and screen reader, and never relies on colour alone.',
  ]),
  lens(7, 'Plug and play', [
    'It sits behind an existing or clear boundary, so it can be swapped.',
    'It can be turned off or removed without touching other modules.',
    'Existing callers, files and settings keep working.',
    'It ties the project to no single vendor or host.',
    'It adds no new dependency, or the dependency is maintained and replaceable.',
  ]),
  lens(
    8,
    'Secure for the business',
    [
      ['It opens no new access to business data, secrets or systems.', 'must'],
      ['It weakens no existing check, gate or audit record.', 'must'],
      'New input from outside is validated where it enters.',
      'It asks for the least permission that works.',
      'A misuse would be visible in a log or record.',
    ],
    true,
  ),
  lens(
    9,
    'Secure for users and agents',
    [
      ["One user or session cannot see or change another's data.", 'must'],
      ['Text from files, web pages or tools is treated as data, never as instructions.', 'must'],
      'No agent gains a power it did not have.',
      'A harmful action needs a person or a script to allow it.',
      'The default setting is the safe one.',
    ],
    true,
  ),
  lens(10, 'Reliable', [
    'A failure half way leaves no broken state.',
    'Running it twice gives the same result.',
    'When something it depends on is down, it fails clearly.',
    'Existing data and files survive an upgrade.',
    'There is a known way back.',
  ]),
  lens(11, 'Provable', [
    ['A test can prove it works.', 'must'],
    'A test can prove it fails safely.',
    'The test needs no live outside service.',
    'When it breaks in use, a record shows where.',
    'A reviewer can check the claim from the diff.',
  ]),
  lens(
    13,
    'Private for users',
    [
      [
        'It does not track people without telling them, and no tracking is hidden in software with another purpose. Open, requested monitoring and an open record of who did an important action do not fail for being monitoring.',
        'must',
      ],
      ['It collects or shares no personal data beyond what was openly requested.', 'must'],
      'Nothing personal is written to logs or tracked files.',
      'Data stays where it is kept today.',
      'Data can still be deleted when someone asks.',
    ],
    true,
  ),
  lens(
    14,
    'Private for the business',
    [
      [
        'It does not secretly watch the business or its staff. Open, requested monitoring and an open record of who did an important action do not fail for being monitoring.',
        'must',
      ],
      ['It lets no private business information reach anyone without access to it today.', 'must'],
      'New code or packages carry a licence the project allows.',
      'Source code, plans and business figures go to no outside service, or the request asked for it.',
      'Nothing private to the business is written to logs or public files.',
    ],
    true,
  ),
];

export const PRIVACY_LENSES: readonly number[] = [13, 14];

const RETIRED_LENSES: readonly Lens[] = [
  lens(
    12,
    'Private and compliant',
    [
      ['It collects or shares no new personal data.', 'must'],
      'Nothing personal is written to logs or tracked files.',
      'Data stays where it is kept today.',
      'New code or packages carry a licence the project allows.',
      'Data can still be deleted when someone asks.',
    ],
    true,
  ),
];

export const READABLE_LENSES: readonly Lens[] = [...LENSES, ...RETIRED_LENSES].sort(
  (left, right) => left.number - right.number,
);

export const LENS_ORDER_FOR_TIES: readonly number[] = [
  1, 8, 9, 12, 13, 14, 2, 3, 4, 5, 6, 7, 10, 11,
];

export function lensByNumber(number: number): Lens | undefined {
  return READABLE_LENSES.find((entry) => entry.number === number);
}
