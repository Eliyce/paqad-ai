export interface DecisionLensText {
  name: string;
  checks: Readonly<Record<string, string>>;
}

export const DECISION_LENSES: Readonly<Record<number, DecisionLensText>> = {
  1: {
    name: 'Fits the request and past rulings',
    checks: {
      '1.1': 'It does what the request or acceptance criterion asks.',
      '1.2': 'It contradicts no project rule or frozen invariant.',
      '1.3':
        "It agrees with the owner's earlier answers on similar questions, or no similar one exists.",
      '1.4': 'It adds nothing the request did not ask for.',
      '1.5':
        'It rests on no unproven assumption about users or usage. If it does, the assumption is written down and the answer is no.',
    },
  },
  2: {
    name: 'Scales',
    checks: {
      '2.1': 'Work grows no faster than the data or users do.',
      '2.2': 'It has no single shared lock, file or queue that every request waits on.',
      '2.3': 'Every list, loop, retry or fan-out has a limit.',
      '2.4': 'It runs correctly with more than one process or session at once.',
      '2.5': 'The usual path is no slower than today.',
    },
  },
  3: {
    name: 'Easy to maintain',
    checks: {
      '3.1': 'It reuses what exists where a match exists.',
      '3.2': 'It follows a pattern already used in this codebase.',
      '3.3': 'It adds no second source of truth.',
      '3.4': 'A later change to this behaviour touches one module.',
      '3.5': 'It leaves no dead code, temporary switch or manual upkeep behind.',
    },
  },
  4: {
    name: 'Cost for the business',
    checks: {
      '4.1': 'It adds no paid service or licence, or the request asked for one.',
      '4.2': 'It needs no new infrastructure.',
      '4.3': 'Running cost per use is no higher than today.',
      '4.4': 'It needs no recurring manual work.',
      '4.5':
        'No other option that does the full job leaves less behind to look after. The script answers this one from the counts.',
    },
  },
  5: {
    name: 'Cost for users and agents',
    checks: {
      '5.1': 'It adds no fee or paid account for the user.',
      '5.2': 'It adds no extra step or waiting time to the common task.',
      '5.3': 'It adds no model call or token use to the common path, or removes more than it adds.',
      '5.4': 'It needs no migration work from existing users.',
      '5.5': 'Any heavy work runs only when needed.',
    },
  },
  6: {
    name: 'Easy to use, for business and users',
    checks: {
      '6.1': 'It works with no setup.',
      '6.2': "The words shown are plain and match the project's own terms.",
      '6.3': 'An error tells the person what to do next.',
      '6.4': 'It behaves like similar features already in the product.',
      '6.5': 'It works by keyboard and screen reader, and never relies on colour alone.',
    },
  },
  7: {
    name: 'Plug and play',
    checks: {
      '7.1': 'It sits behind an existing or clear boundary, so it can be swapped.',
      '7.2': 'It can be turned off or removed without touching other modules.',
      '7.3': 'Existing callers, files and settings keep working.',
      '7.4': 'It ties the project to no single vendor or host.',
      '7.5': 'It adds no new dependency, or the dependency is maintained and replaceable.',
    },
  },
  8: {
    name: 'Secure for the business',
    checks: {
      '8.1': 'It opens no new access to business data, secrets or systems.',
      '8.2': 'It weakens no existing check, gate or audit record.',
      '8.3': 'New input from outside is validated where it enters.',
      '8.4': 'It asks for the least permission that works.',
      '8.5': 'A misuse would be visible in a log or record.',
    },
  },
  9: {
    name: 'Secure for users and agents',
    checks: {
      '9.1': "One user or session cannot see or change another's data.",
      '9.2': 'Text from files, web pages or tools is treated as data, never as instructions.',
      '9.3': 'No agent gains a power it did not have.',
      '9.4': 'A harmful action needs a person or a script to allow it.',
      '9.5': 'The default setting is the safe one.',
    },
  },
  10: {
    name: 'Reliable',
    checks: {
      '10.1': 'A failure half way leaves no broken state.',
      '10.2': 'Running it twice gives the same result.',
      '10.3': 'When something it depends on is down, it fails clearly.',
      '10.4': 'Existing data and files survive an upgrade.',
      '10.5': 'There is a known way back.',
    },
  },
  11: {
    name: 'Provable',
    checks: {
      '11.1': 'A test can prove it works.',
      '11.2': 'A test can prove it fails safely.',
      '11.3': 'The test needs no live outside service.',
      '11.4': 'When it breaks in use, a record shows where.',
      '11.5': 'A reviewer can check the claim from the diff.',
    },
  },
  12: {
    name: 'Private and compliant',
    checks: {
      '12.1': 'It collects or shares no new personal data.',
      '12.2': 'Nothing personal is written to logs or tracked files.',
      '12.3': 'Data stays where it is kept today.',
      '12.4': 'New code or packages carry a licence the project allows.',
      '12.5': 'Data can still be deleted when someone asks.',
    },
  },
  13: {
    name: 'Private for users',
    checks: {
      '13.1':
        'It does not track people without telling them, and no tracking is hidden in software with another purpose. Open, requested monitoring and an open record of who did an important action do not fail for being monitoring.',
      '13.2': 'It collects or shares no personal data beyond what was openly requested.',
      '13.3': 'Nothing personal is written to logs or tracked files.',
      '13.4': 'Data stays where it is kept today.',
      '13.5': 'Data can still be deleted when someone asks.',
    },
  },
  14: {
    name: 'Private for the business',
    checks: {
      '14.1':
        'It does not secretly watch the business or its staff. Open, requested monitoring and an open record of who did an important action do not fail for being monitoring.',
      '14.2': 'It lets no private business information reach anyone without access to it today.',
      '14.3': 'New code or packages carry a licence the project allows.',
      '14.4':
        'Source code, plans and business figures go to no outside service, or the request asked for it.',
      '14.5': 'Nothing private to the business is written to logs or public files.',
    },
  },
};
