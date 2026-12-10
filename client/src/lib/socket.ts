import { io, type Socket } from 'socket.io-client';
import { BACKEND_URL } from './config';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io(BACKEND_URL || undefined, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      reconnectionDelay: 800,
      reconnectionDelayMax: 4000,
    });
  }
  return socket;
}

export function subscribeToJob(jobId: string, onUpdate: (payload: unknown) => void): () => void {
  const client = getSocket();
  client.emit('subscribe', jobId);

  const handler = (payload: unknown) => onUpdate(payload);
  client.on('job:update', handler);

  return () => {
    client.off('job:update', handler);
    client.emit('unsubscribe', jobId);
  };
}
