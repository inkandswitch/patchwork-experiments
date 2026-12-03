// A dedicated worker started by worker-kinds' shared worker. It says it is
// up; told to spin, it takes a lock and never yields again; handed a port,
// it answers on it.

self.onmessage = ({ data }) => {
  if (data?.type === 'spin') {
    navigator.locks.request(data.lock, () => {
      self.postMessage('spinning');
      // give the message a turn to leave, then never yield again
      return new Promise(() => setTimeout(() => { for (;;) {} }, 50));
    });
  } else if (data?.type === 'hold') {
    // holds a lock for as long as it lives, and stays responsive
    navigator.locks.request(data.lock, () => {
      self.postMessage('holding');
      return new Promise(() => {});
    });
  } else if (data?.type === 'port') {
    data.port.onmessage = ({ data: said }) => said === 'ping' && data.port.postMessage('pong from nested');
    data.port.start?.();
  }
};
self.postMessage('up');
