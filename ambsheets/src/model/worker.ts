// A worker of the page's. It is one of two things, by what it is sent.
//
// The page's evaluation: an EvaluationServer, connected to whoever started it (see
// remote.ts), doing its work in slices and reporting as it goes.
//
// Or one of the hands of the page's pool (see ../ui/pool.ts): it is sent a piece
// (pieces.ts), works it out, and sends back what it found. To stop it, it is terminated.

import { workOut, type Piece } from './pieces';
import { EvaluationServer, type ToWorker } from './remote';

const scope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: ToWorker | { type: 'piece'; piece: Piece } }) => void) | null;
};

const server = new EvaluationServer((message) => scope.postMessage(message));
scope.onmessage = ({ data }) => {
  if (data.type === 'piece') scope.postMessage(workOut(data.piece));
  else server.receive(data);
};
