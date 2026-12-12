// Pieces of an evaluation: worked out apart, they add up to what one evaluation would
// have found. (How pieces get asked for is in share.test.ts.)

import { describe, expect, test } from 'vitest';
import { ASError, valueKey, type RawValue } from '../src/lang/values';
import { passes, summarize, viewOf, type Filter, type Filters } from '../src/model/analysis';
import { compileSheet } from '../src/model/compile';
import { FocusEvaluation, findMatching } from '../src/model/focus';
import pieceTask, { type FoundDoc } from '../src/model/piece-task';
import {
  cellsOf,
  ISLAND,
  focusPiece,
  focusSize,
  pack,
  pieceName,
  pieceSeed,
  samplePiece,
  sampleSize,
  unpack,
  workOut,
} from '../src/model/pieces';
import { EvaluationServer, RemoteEvaluator, received } from '../src/model/remote';
import { Evaluation, evaluate, mergeAnalysis, type CellAnalysis, type EvalSettings, type Run } from '../src/model/run';
import { sheet } from './sheet';

const MODEL = { A1: '=normal(10, 2)', A2: '{1, 2, 3}', A3: '=A1 * A2', A4: '=10 / (A2 - 2)', A5: '=A3 > 20' };
const sampling = (samples: number, seed = 0.5): EvalSettings => ({ mode: 'montecarlo', samples, seed });

/** What amb-engine's analysis says of a column, worked out the slow way. */
function analysisOf(column: RawValue[]): CellAnalysis {
  const histogram = new Map<string, number>();
  for (const value of column) histogram.set(valueKey(value), (histogram.get(valueKey(value)) ?? 0) + 1);
  const numbers = column.filter((value) => typeof value === 'number') as number[];
  return {
    histogram: histogram.size <= 25 ? histogram : undefined,
    stats:
      numbers.length === column.length
        ? {
            min: numbers.reduce((a, b) => Math.min(a, b), Infinity),
            max: numbers.reduce((a, b) => Math.max(a, b), -Infinity),
            avg: numbers.reduce((a, b) => a + b, 0) / numbers.length,
          }
        : undefined,
  };
}

const byKey = (histogram: Map<any, number> | undefined) =>
  histogram && new Map([...histogram].map(([value, count]) => [valueKey(value), count]));

describe('describing a piece', () => {
  test('a sheet is described by its cells, without the empty cells at the end of each row, and by its size', () => {
    const data = sheet({ A1: '1', C2: '=A1 + 1' }, 100, 26);
    const [first, second, ...rest] = cellsOf(data);
    expect(first).toEqual(['1', ...new Array(25).fill(null)]);
    expect(second).toEqual([null, null, '=A1 + 1']);
    expect(rest).toEqual(new Array(98).fill([]));
    expect(cellsOf([['', undefined], [null]])).toEqual([[null, null], []]);
    expect(cellsOf([])).toEqual([]);
    expect(cellsOf('not a sheet')).toEqual([]);
    // (and it compiles to the same sheet)
    expect(compileSheet(cellsOf(data)).cells.get('C2')?.value).toBe(2);
  });

  test('every piece has a seed of its own, which is not the seed of the work done here', () => {
    const seeds = Array.from({ length: 200 }, (_, k) => pieceSeed(0.5, k));
    expect(new Set([0.5, ...seeds]).size).toBe(201);
    expect(seeds.every((seed) => seed >= 0 && seed < 1)).toBe(true);
    expect(pieceSeed(0.5, 3)).toBe(pieceSeed(0.5, 3));
  });

  test('how big a piece is depends on the sheet alone, and stays within bounds', () => {
    expect(sampleSize(10)).toBe(10_000);
    expect(sampleSize(1)).toBe(20_000);
    expect(sampleSize(500)).toBe(1_000);
    expect(focusSize(10)).toBe(2_000);
    expect(focusSize(500)).toBe(1_000);
  });

  test('the same piece has the same name whoever describes it, and any other piece another', () => {
    const cells = cellsOf(sheet(MODEL));
    const piece = samplePiece(cells, 0.5, 0, 1_000);
    const name = pieceName(piece, '/pkg/dist/piece-task.js');
    expect(pieceName(samplePiece(cellsOf(sheet(MODEL, 50, 20)), 0.5, 0, 1_000), '/pkg/dist/piece-task.js')).toBe(name);
    const others = [
      pieceName(samplePiece(cells, 0.5, 1, 1_000), '/pkg/dist/piece-task.js'),
      pieceName(samplePiece(cells, 0.25, 0, 1_000), '/pkg/dist/piece-task.js'),
      pieceName(samplePiece(cells, 0.5, 0, 2_000), '/pkg/dist/piece-task.js'),
      pieceName(samplePiece(cellsOf(sheet({ ...MODEL, A2: '{1, 2}' })), 0.5, 0, 1_000), '/pkg/dist/piece-task.js'),
      pieceName(piece, '/newer-pkg/dist/piece-task.js'),
      pieceName(focusPiece(cells, new Map(), 0.5, 0, 1_000), '/pkg/dist/piece-task.js'),
    ];
    expect(new Set([name, ...others]).size).toBe(7);
  });

  test('a piece is of a sheet the size the sheet is: empty cells past the last line are empty, not off the sheet', () => {
    const data = sheet({ A1: '={1, 2} + SUM(C1:C40)', B1: '={1, 2} + D90' }, 100, 26);
    const values = (compiled: ReturnType<typeof compileSheet>, addr: string) =>
      [...compiled.engine!.scenarios()].map((scenario: Record<string, unknown>) => String(scenario[addr]));
    const [page, piece] = [compileSheet(data), compileSheet(cellsOf(data))];
    expect(values(piece, 'A1')).toEqual(values(page, 'A1'));
    expect(values(piece, 'B1')).toEqual(values(page, 'B1'));
    expect(values(page, 'A1')).not.toContain('#REF!');
    // (and it is small all the same: a hundred empty rows are a hundred [])
    expect(JSON.stringify(cellsOf(data)).length).toBeLessThan(600);
  });

  test("a piece is named by the sheet's scenarios: a label typed since leaves its name as it was", () => {
    const code = '/pkg/dist/piece-task.js';
    const name = pieceName(samplePiece(cellsOf(sheet(MODEL)), 0.5, 0, 1_000), code);
    const labelled = cellsOf(sheet({ ...MODEL, F9: 'a note', G2: '42' }));
    expect(pieceName(samplePiece(labelled, 0.5, 0, 1_000), code)).toBe(name);
    // (and it still says the text it was given, which is what its title is made from)
    expect(samplePiece(labelled, 0.5, 0, 1_000).cells).toBe(labelled);
  });
});

describe('working a piece out', () => {
  test('a piece of sampling is the scenarios an evaluation from its seed draws', () => {
    const data = sheet(MODEL);
    const piece = samplePiece(cellsOf(data), 0.5, 2, 3_000);
    const found = received(workOut(piece));
    const same = evaluate(compileSheet(data), sampling(3_000, pieceSeed(0.5, 2)));
    expect(found.n).toBe(3_000);
    expect(found.columns.A3).toEqual(same.columns.A3);
    expect(found.columns.A4.map(valueKey)).toEqual(same.columns.A4.map(valueKey));
    expect(found.analysis.A1.stats).toEqual(same.analysis.A1.stats);
    // and not the ones the work done here draws
    expect(found.columns.A1.slice(0, 5)).not.toEqual(evaluate(compileSheet(data), sampling(5)).columns.A1);
  });

  test('a piece of a search is scenarios that satisfy the filters, and how the search went', () => {
    const data = sheet({ A1: '=normal(0, 1)', A2: '=normal(0, 1)', A3: '=A1 + A2' });
    const filters: Filters = new Map<string, Filter>([['A3', { kind: 'range', min: 5, max: 6 }]]);
    const found = received(workOut(focusPiece(cellsOf(data), filters, 0.5, 0, 500)));
    expect(found.n).toBe(500);
    expect(found.columns.A3.every((value) => passes(filters.get('A3')!, value))).toBe(true);
    expect(found.status?.phase).toBe('sampling');
    expect(found.status!.probability).toBeGreaterThan(0);
    expect(found.status!.probability).toBeLessThan(0.01);
  });

  test('a piece of a search is a search with a small population, which finds its way sooner', () => {
    const data = sheet({ A1: '=normal(0, 1)', A2: '=normal(0, 1)', A3: '=normal(0, 1)', A4: '=A1 + A2 + A3' });
    const filters: Filters = new Map<string, Filter>([['A4', { kind: 'range', min: 9, max: 10 }]]);
    const piece = focusPiece(cellsOf(data), filters, 0.5, 0, 500);
    expect(piece).toMatchObject({ kind: 'focus', particles: ISLAND, count: 500 });
    const island = received(workOut(piece));
    const full = findMatching(compileSheet(data), filters, { target: 500, seed: piece.seed });
    expect(island.n).toBe(500);
    // (the work of a search is evaluating scenarios, and an island evaluates far fewer)
    expect(island.status!.evaluations).toBeLessThan(full.evaluations / 3);
    // what each says about how rare matching scenarios are agrees, roughly
    expect(Math.abs(Math.log10(island.status!.probability / full.probability))).toBeLessThan(1);
  });

  test('what was found survives being packed, with its errors, NaN and infinities', async () => {
    const data = sheet({ A1: '{0, 1, 2}', A2: '=10 / (A1 - 1)' });
    const found = workOut(samplePiece(cellsOf(data), 0.5, 0, 300));
    found.rows.odd = [NaN, Infinity, -Infinity, 0, null, 'text', true];
    const bytes = await pack(found);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBeLessThan(JSON.stringify(found).length);
    const back = await unpack(bytes);
    expect(back.rows.odd).toEqual([NaN, Infinity, -Infinity, 0, null, 'text', true]);
    expect(back.n).toBe(300);
    const [sent, arrived] = [received(found), received(back)];
    expect(arrived.columns.A2.map(valueKey)).toEqual(sent.columns.A2.map(valueKey));
    expect(arrived.columns.A2.some((value) => value instanceof ASError)).toBe(true);
    expect(new Set(arrived.columns.A2.filter((value) => value instanceof ASError)).size).toBe(1);
    expect(byKey(arrived.analysis.A2.histogram)).toEqual(byKey(sent.analysis.A2.histogram));
  });

  test('as a task: it gives back a document with what it found, marked as no draft content, says how far along it is, and stops when told', async () => {
    const piece = samplePiece(cellsOf(sheet(MODEL)), 0.5, 0, 20_000);
    const made: FoundDoc[] = [];
    const progress: unknown[] = [];
    const context = (signal: AbortSignal, progressReports = true) => ({
      signal,
      progressReports,
      progress: (value: unknown) => progress.push(value),
      repo: { create: (doc: FoundDoc) => (made.push(doc), { url: `automerge:made${made.length}` }) },
    });

    const result = await pieceTask(piece, context(new AbortController().signal));
    expect(result).toEqual({ n: 20_000, found: 'automerge:made1' });
    expect(await unpack(made[0].found)).toEqual(workOut(piece));
    // (a document of the asker's, not of the sheet: Patchwork's drafts leave it alone)
    expect(made[0]['@patchwork']).toEqual({ draftContent: false });
    // (how far along it is, as a fraction and in words, as the Tasks package's pages show it)
    expect(progress.at(-1)).toEqual({ fraction: 1, says: 'Drew 20,000 of 20,000 scenarios' });
    // and to an older Tasks, which would show that as text, the fraction alone, which it shows as a percentage
    await pieceTask(piece, context(new AbortController().signal, false));
    expect(progress.at(-1)).toBe(1);

    const stop = new AbortController();
    const stopped = pieceTask(samplePiece(piece.cells, 0.5, 1, 5_000_000), context(stop.signal));
    setTimeout(() => stop.abort(new Error('cancelled')), 20);
    await expect(stopped).rejects.toThrow('cancelled');
    expect(made.length).toBe(2);
  });
});

describe('adding pieces to an evaluation', () => {
  test('a run that is given pieces draws that many fewer scenarios itself, and its analysis is of all of them', () => {
    const data = sheet(MODEL);
    const compiled = compileSheet(data);
    const evaluation = new Evaluation(compiled, sampling(10_000));
    evaluation.advance(0); // (a first slice)
    const own = evaluation.run.n;
    expect(own).toBeLessThan(1_000);

    for (const k of [0, 1, 2]) evaluation.add(received(workOut(samplePiece(cellsOf(data), 0.5, k, 3_000))));
    expect(evaluation.run.n).toBe(own + 9_000);
    expect(evaluation.run.helped).toBe(9_000);
    expect(evaluation.run.done).toBe(false);

    evaluation.advance();
    const { run } = evaluation;
    expect(run.done).toBe(true);
    expect(run.n).toBe(10_000);
    expect(run.helped).toBe(9_000);
    for (const key of compiled.columns) expect(run.columns[key].length).toBe(10_000);

    // the scenarios are the ones drawn here followed by the pieces', and all different
    const first = evaluate(compiled, sampling(1_000));
    expect(run.columns.A1.slice(0, own)).toEqual(first.columns.A1.slice(0, own));
    expect(new Set(run.columns.A1).size).toBe(10_000);

    // the analysis is what amb-engine would have said of all of them
    for (const id of ['A1', 'A2', 'A3', 'A4', 'A5']) {
      const expected = analysisOf(run.columns[id]);
      expect(byKey(run.analysis[id]?.histogram), id).toEqual(expected.histogram);
      if (expected.stats) {
        expect(run.analysis[id].stats!.min).toBe(expected.stats.min);
        expect(run.analysis[id].stats!.max).toBe(expected.stats.max);
        expect(run.analysis[id].stats!.avg).toBeCloseTo(expected.stats.avg, 9);
      } else {
        expect(run.analysis[id]?.stats, id).toBeUndefined();
      }
    }
    // and the summaries the UI shows come out of it
    expect(summarize({ addr: 'A2', spec: null }, viewOf(run)).values!.reduce((sum, v) => sum + v.count, 0)).toBe(10_000);
  });

  test('a piece is not added to a run that checks every scenario, or to one that is done', () => {
    const data = sheet({ A1: '{1, 2, 3}', A2: '=A1 * 2' });
    const piece = received(workOut(samplePiece(cellsOf(data), 0.5, 0, 100)));
    const exhaustive = new Evaluation(compileSheet(data), { mode: 'auto', samples: 1_000, seed: 0.5 });
    exhaustive.add(piece);
    exhaustive.advance();
    expect(exhaustive.run).toMatchObject({ mode: 'exhaustive', n: 3, helped: 0 });

    const sampled = new Evaluation(compileSheet(data), sampling(50));
    sampled.advance();
    sampled.add(piece);
    expect(sampled.run).toMatchObject({ n: 50, helped: 0, done: true });
  });

  test('analyses merge: equal errors are one value, and too many values are no histogram', () => {
    const [here, there] = [new ASError('#DIV/0!', 'Division by zero'), new ASError('#DIV/0!', 'Division by zero')];
    const merged = mergeAnalysis(
      { A1: { histogram: new Map<any, number>([[here, 2], [1, 3]]) }, A2: { stats: { min: 0, max: 4, avg: 2 } } },
      5,
      { A1: { histogram: new Map<any, number>([[there, 4], [2, 11]]) }, A2: { stats: { min: -1, max: 3, avg: 1 } } },
      15,
    );
    expect([...merged.A1.histogram!]).toEqual([[here, 6], [1, 3], [2, 11]]);
    expect(merged.A2.stats).toEqual({ min: -1, max: 4, avg: 1.25 });

    const many = (from: number) => new Map(Array.from({ length: 20 }, (_, i) => [from + i, 1]));
    expect(mergeAnalysis({ A1: { histogram: many(0) } }, 20, { A1: { histogram: many(10) } }, 20)).toEqual({});
    expect(mergeAnalysis({ A1: { histogram: many(0) } }, 20, {}, 20)).toEqual({});
    const one = { A1: { histogram: many(0) } };
    expect(mergeAnalysis(one, 20, {}, 0)).toBe(one);
    expect(mergeAnalysis({}, 0, one, 20)).toBe(one);
  });

  test('a search that is given pieces has that many fewer scenarios to find, and can show them before it has found its own way', () => {
    const data = sheet({ A1: '=normal(0, 1)', A2: '=normal(0, 1)', A3: '=A1 + A2' });
    const filters: Filters = new Map<string, Filter>([['A3', { kind: 'range', min: 5, max: 6 }]]);
    const compiled = compileSheet(data);
    const piece = (k: number) => {
      const { status, ...found } = received(workOut(focusPiece(cellsOf(data), filters, 0.5, k, 400)));
      return { ...found, status: status! };
    };

    const search = new FocusEvaluation(compiled, filters, { target: 1_000, seed: 0.5 });
    expect(search.focus.phase).toBe('searching');
    const [first, second] = [piece(0), piece(1)];
    search.add(first);
    expect(search.focus).toMatchObject({ n: 400, helped: 400, phase: 'sampling', done: false });
    expect(search.focus.probability).toBe(first.status.probability);
    search.add(second);
    // (what two searches say about how rare matching scenarios are is the average of what each says)
    expect(search.focus.probability).toBeCloseTo((first.status.probability + second.status.probability) / 2, 12);
    expect(search.focus.evaluations).toBe(first.status.evaluations + second.status.evaluations);
    expect(search.focus.relativeError).toBeLessThan(Math.max(first.status.relativeError, second.status.relativeError));
    search.advance();
    expect(search.focus).toMatchObject({ n: 1_000, helped: 800, phase: 'sampling', done: true });
    expect(search.focus.columns.A3.every((value) => passes(filters.get('A3')!, value))).toBe(true);
    // (once the search here has found its way, how it went is what is said)
    expect(search.focus.evaluations).toBe(findMatching(compiled, filters, { target: 200, seed: 0.5 }).evaluations);

    // no more than were wanted
    const small = new FocusEvaluation(compiled, filters, { target: 100, seed: 0.5 });
    small.add(piece(0));
    expect(small.focus).toMatchObject({ n: 100, helped: 100, done: true });
    expect(small.focus.columns.A3.length).toBe(100);
  });

  test('pieces reach an evaluation that is going on in a worker, and come back as part of its run', async () => {
    const data = sheet(MODEL);
    const compiled = compileSheet(data);
    const runs: Run[] = [];
    let wake = () => {};
    const server: EvaluationServer = new EvaluationServer((message) => client.receive(structuredClone(message)));
    const client: RemoteEvaluator = new RemoteEvaluator(
      (message) => setTimeout(() => server.receive(structuredClone(message)), 0),
      { onRun: (run) => (runs.push(run), wake()), onFocus: () => {}, onExact: () => {} },
    );
    const until = (condition: () => boolean) =>
      new Promise<void>((resolve) => {
        const check = () => (condition() ? resolve() : (wake = check));
        check();
      });

    client.setSheet(compiled, data, sampling(400_000), true);
    await until(() => runs.length > 0);
    for (const k of [0, 1, 2, 3]) client.addToRun(workOut(samplePiece(cellsOf(data), 0.5, k, 50_000)));
    await until(() => runs.at(-1)!.done);
    server.dispose();

    const run = runs.at(-1)!;
    expect(run.n).toBe(400_000);
    expect(run.helped).toBe(200_000);
    expect(run.columns.A3.length).toBe(400_000);
    expect(run.columns.A4.filter((value) => value instanceof ASError).length).toBeGreaterThan(100_000);
    expect(new Set(run.columns.A4.filter((value) => value instanceof ASError)).size).toBe(1);
    const expected = analysisOf(run.columns.A2);
    expect(byKey(run.analysis.A2.histogram)).toEqual(expected.histogram);
    expect(run.analysis.A1.stats!.avg).toBeCloseTo(analysisOf(run.columns.A1).stats!.avg, 9);
  });
});
