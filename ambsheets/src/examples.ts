// Example sheets, offered by the Examples button (ui/Examples.tsx) and when a sheet is
// empty. Each is { address: cell text }, and the filters it opens with if it has any.

import type { SavedFilter, SavedFilters } from './model/savedFilters';

export interface Example {
  name: string;
  blurb: string;
  cells: Record<string, string>;
  /**
   * The ones that ask about something rare open with the question already asked, so
   * that what is seen first is the answer being sought out.
   */
  filters?: SavedFilters;
  /**
   * The cell it opens on: the one that answers its question (a total, a yes or no, a hand),
   * so that what is seen first, in the details, is the answer and its spread, not A1's title.
   */
  opensAt: string;
}

/** A filter for the scenarios in which a true/false cell is true. */
const yes: SavedFilter = { kind: 'values', keys: ['true'] };

export const examples: Example[] = [
  {
    name: 'Monthly budget',
    opensAt: 'B7',
    blurb: 'Two cars × three apartments: six scenarios, all of them checked.',
    cells: {
      A1: 'Monthly budget',
      A3: 'Car',
      B3: 'car = {500, 1200}',
      A4: 'Apartment',
      B4: 'apartment = {2800, 3700, 4200}',
      A5: 'Netflix',
      B5: '18',
      A7: 'TOTAL',
      B7: 'total = SUM(B3:B5)',
      A8: 'Can afford?',
      B8: '=total <= 4200',
    },
  },
  {
    name: 'Wedding',
    opensAt: 'B11',
    blurb: 'Venue, day and guest list. Filter on the total to see which choices fit a budget.',
    cells: {
      A1: 'Wedding',
      A3: 'Venue',
      B3: 'venue = {"Library", "Yacht club", "Barn"}',
      A4: 'Day',
      B4: 'day = {"Weekday", "Weekend"}',
      A5: 'Guests',
      B5: 'guests = {40 to 160 by 20}',
      A7: 'Venue fee',
      B7: 'fee = IF(venue = "Library", 2500, IF(venue = "Barn", 5000, 9000)) * IF(day = "Weekend", 1.5, 1)',
      A8: 'Catering per guest',
      B8: 'perGuest = IF(venue = "Yacht club", 140, 95)',
      A9: 'Catering',
      B9: '=guests * perGuest',
      A11: 'TOTAL',
      B11: 'total = fee + B9',
      A12: 'Under $20k?',
      B12: '=total <= 20000',
    },
  },
  {
    name: 'Project estimate',
    opensAt: 'B9',
    blurb: 'Each duration is a range (at least, most likely, at most), so there are infinitely many scenarios: they are sampled.',
    cells: {
      A1: 'Project estimate (days)',
      A3: 'Design',
      B3: 'design = triangular(6, 10, 16)',
      A4: 'Build',
      B4: 'build = triangular(15, 25, 45)',
      A5: 'Test',
      B5: 'test = uniform(5, 15)',
      A6: 'Needs rework?',
      B6: 'rework = {true, false x 3}',
      A7: 'Rework',
      B7: '=IF(rework, build * 0.4, 0)',
      A9: 'TOTAL',
      B9: 'total = design + build + test + B7',
      A10: 'Done in 8 weeks?',
      B10: '=total <= 40',
      A11: 'Done in 4 weeks?',
      B11: '=total <= 20',
    },
  },
  {
    name: 'Savings',
    opensAt: 'B13',
    blurb: 'A balance over five years, for each rate and deposit: a range-valued cell, shown as a line chart.',
    cells: {
      A1: 'Savings',
      A2: 'Interest rate',
      B2: 'rate = {0.02, 0.05, 0.08}',
      A3: 'Yearly deposit',
      B3: 'deposit = {1000, 2000}',
      A5: 'Year',
      B5: 'Balance',
      A6: '0',
      B6: '5000',
      ...Object.fromEntries(
        Array.from({ length: 5 }, (_, i) => [
          ['A' + (i + 7), String(i + 1)],
          ['B' + (i + 7), `=B${i + 6} * (1 + rate) + deposit`],
        ]).flat(),
      ),
      A13: 'Over time',
      B13: 'growth = A6:B11',
    },
  },
  {
    name: 'Digits puzzle',
    opensAt: 'B7',
    blurb: 'AB × CDE = FGHI using each digit from 1 to 9 once. Filter on "Solved?" to find the seven answers.',
    cells: {
      A1: 'AB × CDE = FGHI, using each digit from 1 to 9 once',
      A3: 'Digits',
      B3: 'digits = permutation(1, 2, 3, 4, 5, 6, 7, 8, 9)',
      A4: 'AB',
      B4: 'ab = INDEX(digits, 1) * 10 + INDEX(digits, 2)',
      A5: 'CDE',
      B5: 'cde = INDEX(digits, 3) * 100 + INDEX(digits, 4) * 10 + INDEX(digits, 5)',
      A6: 'FGHI',
      B6: 'fghi = INDEX(digits, 6) * 1000 + INDEX(digits, 7) * 100 + INDEX(digits, 8) * 10 + INDEX(digits, 9)',
      A7: 'Solved?',
      B7: '=ab * cde = fghi',
    },
  },
  {
    name: 'Ten dice',
    opensAt: 'B5',
    blurb:
      '60 million scenarios, so they are sampled. It opens filtered on a total of 54 or more, which a sample hardly ever has: such throws are searched for.',
    filters: { B6: yes },
    cells: {
      A1: 'Ten dice',
      A3: 'Dice',
      ...row(3, 'B', Array.from({ length: 10 }, () => '{1 to 6}')),
      A5: 'Total',
      B5: 'total = SUM(B3:K3)',
      A6: '54 or more?',
      B6: '=total >= 54',
    },
  },
  // The ones below (and the dice above) ask about something that almost never happens,
  // which sampling at random hardly ever comes across: filtering on it starts a search
  // (model/focus.ts), and the search is the work that people looking at the sheet can
  // share (model/share.ts).
  pokerHands(),
  retirement(),
  renovation(),
  sudoku(),
];

/** The cells of a row, from a column on: row(4, 'B', ['a', 'b']) is { B4: 'a', C4: 'b' }. */
function row(n: number, from: string, texts: string[]): Record<string, string> {
  return Object.fromEntries(texts.map((text, i) => [String.fromCharCode(from.charCodeAt(0) + i) + n, text]));
}

function pokerHands(): Example {
  const hand = ['B', 'C', 'D', 'E', 'F'];
  const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const deck = ['♠', '♥', '♦', '♣'].flatMap((suit, s) => ranks.map((rank, r) => [rank + suit, r + 2, s + 1]));
  return {
    name: 'Poker hands',
    opensAt: 'B15',
    blurb:
      'Five cards from a deck: 2,598,960 hands, all equally likely. A straight flush is 40 of them, 1 in 64,974, so a sample has none. It opens filtered on "Straight flush?": they are searched for, counted exactly, and can be stepped through one by one.',
    filters: { B19: yes },
    cells: {
      A1: 'Poker: a hand of five cards',
      // (five of the 52, in no particular order: a deck in every order would make each
      // hand into countless scenarios, one for every way the rest of the deck could lie)
      A3: 'Hand',
      B3: 'hand = combination(5, H2:H53)',
      A5: 'Card',
      ...row(5, 'B', hand.map((_, i) => `=INDEX(hand, ${i + 1})`)),
      A6: 'Rank',
      ...row(6, 'B', hand.map((col) => `=VLOOKUP(${col}5, H2:J53, 2)`)),
      A7: 'Rank, ace low',
      ...row(7, 'B', hand.map((col) => `=IF(${col}6 = 14, 1, ${col}6)`)),
      A8: 'Suit',
      ...row(8, 'B', hand.map((col) => `=VLOOKUP(${col}5, H2:J53, 3)`)),
      // 5 in all when the five ranks differ, 7 with one pair, 9 with two, 11 with three
      // of a kind, 13 for a full house, 17 with four of a kind
      A9: 'Cards of its rank',
      ...row(9, 'B', hand.map((col) => '=' + hand.map((other) => `IF(${col}6 = ${other}6, 1, 0)`).join(' + '))),
      A10: 'Suit of the first?',
      ...row(10, 'B', hand.map((col) => `=IF(${col}8 = B8, 1, 0)`)),
      A12: 'Alike',
      B12: 'alike = SUM(B9:F9)',
      A13: 'Suited',
      B13: 'suited = SUM(B10:F10)',
      A14: 'Spread',
      B14: 'spread = MIN(MAX(B6:F6) - MIN(B6:F6), MAX(B7:F7) - MIN(B7:F7))',
      A15: 'Hand',
      B15: '=IF(AND(alike = 5, spread = 4, suited = 5), "Straight flush", IF(alike = 17, "Four of a kind", IF(alike = 13, "Full house", IF(suited = 5, "Flush", IF(AND(alike = 5, spread = 4), "Straight", IF(alike = 11, "Three of a kind", IF(alike = 9, "Two pair", IF(alike = 7, "One pair", "High card"))))))))',
      A17: 'Four of a kind?',
      B17: '=alike = 17',
      // A search for something rare needs to be told when it is getting warmer (see
      // "Filters that hardly anything matches" in the README): this counts the cards off
      // suit, the pairs, and the gaps.
      A18: 'Away from a straight flush',
      B18: 'away = (5 - suited) + (alike - 5) / 2 + ABS(spread - 4)',
      A19: 'Straight flush?',
      B19: '=away = 0',
      H1: 'Card',
      I1: 'Rank',
      J1: 'Suit',
      ...Object.assign({}, ...deck.map((card, i) => row(i + 2, 'H', card.map(String)))),
    },
  };
}

function retirement(): Example {
  const [first, last] = [10, 45]; // the rows for ages 65 to 100
  return {
    name: 'Will the money last?',
    opensAt: 'B8',
    blurb:
      'Retiring at 65 on the 4% rule, with a different market every year. About one future in six is broke by 100. It opens filtered on "Broke by 80?": the one in two thousand that nobody plans for.',
    filters: { B6: yes },
    cells: {
      A1: 'Will the money last?',
      A3: 'Savings at 65',
      B3: 'savings = 1000000',
      A4: 'Spending per year',
      B4: 'spending = 40000',
      A5: 'Return above inflation',
      B5: 'each year: normal(5%, 11%)',
      A6: 'Broke by 80?',
      B6: `=B${first + 15} <= 0`,
      A7: 'Broke by 100?',
      B7: `=B${last} <= 0`,
      A8: 'Over time',
      B8: `path = A${first}:B${last}`,
      A9: 'Age',
      B9: 'Balance',
      C9: 'Return',
      [`A${first}`]: '65',
      [`B${first}`]: '=savings',
      ...Object.assign(
        {},
        ...Array.from({ length: last - first }, (_, i) => {
          const n = first + 1 + i;
          return row(n, 'A', [String(66 + i), `=MAX(0, (B${n - 1} - spending) * (1 + C${n}))`, '=normal(0.05, 0.11)']);
        }),
      ),
    },
  };
}

function renovation(): Example {
  // [what, materials: at least, most likely, at most; days of work: the same three]
  type Quote = [string, [number, number, number], [number, number, number] | null];
  const quotes: Quote[] = [
    ['Demolition', [500, 800, 1500], [2, 3, 6]],
    ['Framing and drywall', [1500, 2200, 4000], [4, 6, 11]],
    ['Plumbing', [2000, 3000, 6000], [4, 6, 12]],
    ['Electrical', [1500, 2500, 5000], [4, 6, 11]],
    ['Cabinets', [10000, 14000, 23000], [2, 3, 5]],
    ['Countertops', [3500, 5000, 9000], [1, 1.5, 3]],
    ['Appliances', [6000, 8500, 14500], [0.5, 1, 2]],
    ['Flooring', [2000, 3200, 6000], [2, 3, 6]],
    ['Tile', [800, 1500, 3200], [2, 3, 6]],
    ['Paint', [300, 500, 1000], [1.5, 2.5, 5]],
    ['Permits and design', [2000, 3000, 6000], null],
  ];
  // [what, how likely, what it costs]: what may be found once the walls are open
  const surprises: [string, number, number][] = [
    ['Rot under the sink', 15, 6000],
    ['Old wiring to replace', 10, 9000],
    ['Asbestos to remove', 5, 12000],
  ];
  const q = 5; // the first quote's row
  const s = q + quotes.length + 1; // the first surprise's
  const end = s + surprises.length;
  const triangular = (three: number[]) => `=triangular(${three.join(', ')})`;
  return {
    name: 'Kitchen renovation',
    opensAt: `D${end + 1}`,
    blurb:
      'Eleven quotes, each a range of materials and of days, and three things that may be behind the walls. It opens filtered on "Over $115k?", to show what it takes to go a third over budget.',
    filters: { [`D${end + 4}`]: yes },
    cells: {
      A1: 'Kitchen renovation',
      A2: 'A day of work',
      B2: 'day = 650',
      ...row(4, 'A', ['Quotes', 'Materials', 'Days', 'Cost']),
      ...Object.assign(
        {},
        ...quotes.map(([what, materials, days], i) =>
          row(q + i, 'A', [what, triangular(materials), days ? triangular(days) : '0', `=B${q + i} + C${q + i} * day`]),
        ),
      ),
      [`A${s - 1}`]: 'If we find',
      ...Object.assign(
        {},
        ...surprises.map(([what, chance, cost], i) => ({
          [`A${s + i}`]: what,
          [`D${s + i}`]: `={${cost}: ${chance}%, 0: ${100 - chance}%}`,
        })),
      ),
      [`A${end + 1}`]: 'TOTAL',
      [`D${end + 1}`]: `total = SUM(D${q}:D${end - 1})`,
      [`A${end + 2}`]: 'Budget',
      [`D${end + 2}`]: 'budget = 85000',
      [`A${end + 3}`]: 'Within budget?',
      [`D${end + 3}`]: '=total <= budget',
      [`A${end + 4}`]: 'Over $115k?',
      [`D${end + 4}`]: '=total > 115000',
    },
  };
}

function sudoku(): Example {
  // (the puzzle that illustrates Wikipedia's article on sudoku)
  const puzzle = ['53..7....', '6..195...', '.98....6.', '8...6...3', '4..8.3..1', '7...2...6', '.6....28.', '...419..5', '....8..79'];
  const columns = [...'ABCDEFGHI'];
  const top = 3; // the grid's first row
  const [first, last] = [top, top + 8];
  const cells: Record<string, string> = {};
  // A row is right from the start: the digits it lacks are put in its empty squares, in
  // some order. What is left to chance is whether the columns and the boxes come out right.
  puzzle.forEach((given, r) => {
    const lacks = [...'123456789'].filter((digit) => !given.includes(digit));
    cells['K' + (top + r)] = `row${r + 1} = permutation(${lacks.join(', ')})`;
    let nth = 0;
    [...given].forEach((digit, c) => {
      cells[columns[c] + (top + r)] = digit === '.' ? `=INDEX(row${r + 1}, ${++nth})` : digit;
    });
  });
  // A search for the one way that works needs to be told when it is getting warmer:
  // these count the digits that each column, and each box, still lacks.
  columns.forEach((column, c) => {
    const [left, down] = [3 * (c % 3), top + 3 * Math.floor(c / 3)]; // (the nine boxes, in reading order)
    cells[column + (last + 2)] = `=9 - COUNTUNIQUE(${column}${first}:${column}${last})`;
    cells[column + (last + 3)] = `=9 - COUNTUNIQUE(${columns[left]}${down}:${columns[left + 2]}${down + 2})`;
  });
  return {
    name: 'Sudoku',
    opensAt: `B${last + 5}`,
    blurb:
      'A full-size puzzle. Each row is the digits it lacks, in some order: 240 thousand billion billion ways to fill it in, one of which is right. It opens filtered on "Solved?", and that one is found.',
    filters: { [`B${last + 6}`]: yes },
    cells: {
      A1: 'Sudoku',
      ...cells,
      K2: 'The digits each row lacks, in some order',
      [`K${last + 2}`]: 'Digits missing from each column',
      [`K${last + 3}`]: 'Digits missing from each box',
      [`A${last + 5}`]: 'Missing',
      [`B${last + 5}`]: `missing = SUM(A${last + 2}:I${last + 3})`,
      [`A${last + 6}`]: 'Solved?',
      [`B${last + 6}`]: '=missing = 0',
    },
  };
}
