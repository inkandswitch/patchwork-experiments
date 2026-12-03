// workerd's MessagePort refuses any transfer list, even an empty one, and the
// Repo's MessageChannel adapter always passes one (`postMessage(message,
// transfer)`, transfer undefined). This is the port as the adapter wants it,
// posting with the message alone.
export function workerdPort(port: MessagePort): MessagePort {
  return {
    postMessage: (message: unknown) => port.postMessage(message),
    start: () => port.start(),
    close: () => port.close(),
    addEventListener: (type: string, listener: any, options?: any) => port.addEventListener(type as 'message', listener, options),
    removeEventListener: (type: string, listener: any, options?: any) => port.removeEventListener(type as 'message', listener, options),
  } as unknown as MessagePort;
}
