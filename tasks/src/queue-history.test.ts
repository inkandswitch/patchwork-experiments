// What a queue no longer lists is read from its history: the tasks whose
// entries were deleted or written over, latest first, each once, and none
// that is listed now.

import { describe, expect, it } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { delisted, LOOK_BACK } from './queue-history.js';
import { markNotDraftContent } from './task-client.js';
import { delistTask, listTask, type Queue } from './task-rules.js';

const url = (name: string) => `automerge:${name}`;
const queueOf = (actor = 'aa') => Automerge.from<Queue>({ title: 'a queue', jobs: {} }, { actor });
const list = (queue: Automerge.Doc<Queue>, key: string, task: string, over?: string) =>
  Automerge.change(queue, (q) => listTask(q, key, { taskUrl: url(task), askedAt: 1 }, over && url(over)));
const delist = (queue: Automerge.Doc<Queue>, key: string, task: string) => Automerge.change(queue, (q) => delistTask(q, key, url(task)));
const tasks = (queue: Automerge.Doc<Queue> | undefined, limit?: number) => delisted(queue, limit).map((task) => `${task.key}=${task.taskUrl.slice('automerge:'.length)}`);

describe("a queue's history", () => {
  it('has the tasks whose entries were deleted, latest first, and none still listed', () => {
    let queue = queueOf();
    for (const name of ['a', 'b', 'c', 'd']) {
      queue = list(queue, name, name);
    }
    queue = delist(queue, 'b', 'b');
    queue = delist(queue, 'a', 'a');
    queue = delist(queue, 'd', 'd');
    expect(tasks(queue)).toEqual(['d=d', 'a=a', 'b=b']);
  });

  it('reads past changes that mark the queue as not draft content, with an entry or alone', () => {
    let queue = Automerge.change(queueOf(), (q: any) => {
      listTask(q, 'a', { taskUrl: url('a'), askedAt: 1 });
      markNotDraftContent(q);
    });
    queue = delist(queue, 'a', 'a');
    queue = Automerge.change(queue, (q: any) => (q['@patchwork'] = { type: 'x' }));
    queue = Automerge.change(queue, (q: any) => markNotDraftContent(q));
    expect(tasks(queue)).toEqual(['a=a']);
  });

  it('is read the same from a document that was saved and loaded, and gives no more than asked for', () => {
    let queue = queueOf();
    for (let i = 0; i < 30; i++) {
      queue = delist(list(queue, `k${i}`, `t${i}`), `k${i}`, `t${i}`);
    }
    queue = Automerge.load(Automerge.save(queue));
    expect(tasks(queue, 3)).toEqual(['k29=t29', 'k28=t28', 'k27=t27']);
    expect(tasks(queue)).toHaveLength(20);
  });

  it('has a task whose entry was written over by a later ask under its key, and each task a key named', () => {
    let queue = queueOf();
    queue = list(queue, 'k', 'first');
    queue = list(queue, 'k', 'second', 'first'); // asked again once the first had ended
    expect(tasks(queue)).toEqual(['k=first']);
    queue = delist(queue, 'k', 'second');
    expect(tasks(queue)).toEqual(['k=second', 'k=first']);
  });

  it('has a task once that was delisted twice, and not at all while it is listed again', () => {
    let queue = queueOf();
    queue = delist(list(queue, 'k', 't'), 'k', 't');
    queue = delist(list(queue, 'k', 't'), 'k', 't');
    expect(tasks(queue)).toEqual(['k=t']);
    queue = list(queue, 'again', 't');
    expect(tasks(queue)).toEqual([]);
  });

  it('has what two people took out side by side: both, and one they both took out once', () => {
    let base = queueOf();
    for (const name of ['a', 'b', 'c']) {
      base = list(base, name, name);
    }
    const here = delist(delist(base, 'a', 'a'), 'c', 'c');
    const there = delist(delist(Automerge.clone(base, { actor: 'bb' }), 'b', 'b'), 'c', 'c');
    const merged = Automerge.merge(here, there);
    expect(tasks(merged).toSorted()).toEqual(['a=a', 'b=b', 'c=c']);
  });

  it('takes an entry that is not one for nothing, and anything that is no document for a queue with no past', () => {
    let queue = queueOf();
    queue = Automerge.change(queue, (q) => {
      (q.jobs as Record<string, unknown>).odd = 'not an entry';
    });
    queue = Automerge.change(queue, (q) => {
      delete q.jobs.odd;
    });
    expect(tasks(queue)).toEqual([]);
    expect(tasks(undefined)).toEqual([]);
    expect(delisted({ jobs: { k: { taskUrl: url('t'), askedAt: 1, needs: [] } } })).toEqual([]);
    expect(delisted({} as Queue)).toEqual([]);
  });

  it(`looks ${LOOK_BACK} changes back and no further`, () => {
    let queue = delist(list(queueOf(), 'k', 't'), 'k', 't');
    for (let i = 0; i < LOOK_BACK - 1; i++) {
      queue = Automerge.change(queue, (q) => {
        q.title = `renamed ${i}`;
      });
    }
    expect(tasks(queue)).toEqual(['k=t']);
    queue = Automerge.change(queue, (q) => {
      q.title = 'once more';
    });
    expect(tasks(queue)).toEqual([]);
  });

  it('says when each entry went, by the clock of the change that took it out', () => {
    let queue = list(queueOf(), 'k', 't');
    queue = Automerge.change(queue, { time: 1_700_000_000 }, (q) => delistTask(q, 'k', url('t')));
    expect(delisted(queue)).toEqual([{ key: 'k', taskUrl: url('t'), askedAt: 1, at: 1_700_000_000_000 }]);
  });
});
